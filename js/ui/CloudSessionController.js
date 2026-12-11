/**
 * Controlador de sesión de cuenta y persistencia remota de diagramas (UML-08).
 * Mantiene `DiagramModel`, `Editor`, `CanvasRenderer` y `CommandHistory` completamente
 * desacoplados de HTTP y MongoDB.
 */

import { prepareJsonExport } from '../io/JsonSerializer.js';

/**
 * Crea el controlador que coordina `Editor` con `ApiClient`.
 *
 * @param {{
 *   editor: import('../core/Editor.js').Editor,
 *   apiClient: ReturnType<import('../io/ApiClient.js').createApiClient>,
 *   onStateChange?: (state: object) => void
 * }} deps
 */
export function createCloudSessionController({ editor, apiClient, onStateChange = () => {} }) {
  let user = null;
  let lastPrivateOwnerId = null;
  let activeCloudDiagram = null;
  let diagramsList = [];
  let isDirty = false;
  let inFlightCount = 0;
  let sessionEpoch = 0;
  let documentEpoch = 0;
  let suppressDirtyTracking = false;
  let lastCleanSerialized = JSON.stringify(editor.getDiagramModel().toJSON());

  function getState() {
    return {
      user,
      activeCloudDiagram,
      diagramsList,
      isDirty,
      isBusy: inFlightCount > 0
    };
  }

  function notify() {
    onStateChange(getState());
  }

  function recomputeDirty() {
    const currentSerialized = JSON.stringify(editor.getDiagramModel().toJSON());
    isDirty = currentSerialized !== lastCleanSerialized;
  }

  function syncDirtyFromEditor() {
    if (suppressDirtyTracking) {
      return;
    }
    if (user) {
      lastPrivateOwnerId = user.id;
    }
    const prevDirty = isDirty;
    recomputeDirty();
    if (isDirty !== prevDirty) {
      notify();
    }
  }

  function markClean() {
    lastCleanSerialized = JSON.stringify(editor.getDiagramModel().toJSON());
    isDirty = false;
  }

  function purgeEditorToCleanEmpty() {
    documentEpoch += 1;
    suppressDirtyTracking = true;
    try {
      editor.createNewEmptyDiagram(editor.getDiagramType());
      markClean();
    } finally {
      suppressDirtyTracking = false;
    }
  }

  function clearPrivateSessionState() {
    sessionEpoch += 1;
    user = null;
    activeCloudDiagram = null;
    diagramsList = [];
  }

  function handleSessionMismatchOrExpired(error) {
    if (!error || !user) {
      return;
    }
    if (error.status === 401 || error.code === 'SESSION_USER_MISMATCH') {
      clearPrivateSessionState();
      editor.reportFeedback(
        'error',
        error.code === 'SESSION_USER_MISMATCH'
          ? 'La sesión del navegador cambió a otra cuenta. Tu diagrama permanece local para descargarlo como JSON.'
          : 'Tu sesión ha expirado o fue revocada. Tu diagrama sigue en el editor y puedes descargarlo como JSON.'
      );
      notify();
    }
  }

  function detachCloudDocument() {
    documentEpoch += 1;
    activeCloudDiagram = null;
    if (!user) {
      lastPrivateOwnerId = null;
    }
    markClean();
    notify();
  }

  function applyCleanDocumentLoad(documentSnapshot, cloudMeta = null) {
    suppressDirtyTracking = true;
    try {
      const loaded = editor.loadDocument(documentSnapshot);
      if (!loaded.isValid) {
        return loaded;
      }
      documentEpoch += 1;
      activeCloudDiagram = cloudMeta;
      markClean();
      notify();
      return loaded;
    } finally {
      suppressDirtyTracking = false;
    }
  }

  function assertNotBusy(actionLabel) {
    if (inFlightCount > 0) {
      throw new Error(`Hay otra operación en curso. Espera a que finalice antes de ${actionLabel}.`);
    }
  }

  async function restoreSession() {
    if (inFlightCount > 0) {
      return user;
    }
    const startSessionEpoch = sessionEpoch;
    inFlightCount += 1;
    notify();
    try {
      const res = await apiClient.getSession();
      if (startSessionEpoch !== sessionEpoch) {
        return user;
      }
      user = res && res.authenticated ? res.user : null;
      if (user) {
        lastPrivateOwnerId = user.id;
      }
      return user;
    } catch {
      if (startSessionEpoch === sessionEpoch) {
        user = null;
      }
      return null;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  function handleAccountTransition(nextUser) {
    const previousOwner = lastPrivateOwnerId;
    sessionEpoch += 1;
    user = nextUser;
    diagramsList = [];

    if (previousOwner && previousOwner !== nextUser.id) {
      // Impedir transferencia accidental de documentos privados de otra cuenta (incluso tras 401)
      activeCloudDiagram = null;
      purgeEditorToCleanEmpty();
    }
    lastPrivateOwnerId = nextUser.id;
  }

  async function register(email, password) {
    assertNotBusy('registrar una cuenta');
    inFlightCount += 1;
    notify();
    try {
      const res = await apiClient.register(email, password);
      handleAccountTransition(res.user);
      editor.reportFeedback('ok', `Cuenta creada e iniciada como ${user.email}.`);
      return user;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  async function login(email, password) {
    assertNotBusy('iniciar sesión');
    inFlightCount += 1;
    notify();
    try {
      const res = await apiClient.login(email, password);
      handleAccountTransition(res.user);
      editor.reportFeedback('ok', `Sesión iniciada como ${user.email}.`);
      return user;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  async function logout() {
    assertNotBusy('cerrar sesión');
    const startSessionEpoch = sessionEpoch;
    inFlightCount += 1;
    notify();
    try {
      try {
        await apiClient.logout();
      } catch (error) {
        if (!error || error.status !== 401) {
          const msg = error instanceof Error ? error.message : String(error);
          editor.reportFeedback(
            'error',
            `No se pudo cerrar sesión en el servidor (${msg}). Tu sesión puede seguir activa; inténtalo nuevamente.`
          );
          throw error;
        }
      }

      if (startSessionEpoch !== sessionEpoch) {
        return;
      }

      clearPrivateSessionState();
      lastPrivateOwnerId = null;
      purgeEditorToCleanEmpty();
      editor.reportFeedback('info', 'Sesión cerrada y espacio privado limpiado. Modo invitado activo.');
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  async function refreshDiagrams() {
    if (!user) {
      diagramsList = [];
      notify();
      return [];
    }
    assertNotBusy('actualizar el listado');
    const opSessionEpoch = sessionEpoch;
    inFlightCount += 1;
    notify();
    try {
      const res = await apiClient.listDiagrams();
      if (opSessionEpoch !== sessionEpoch) {
        return [];
      }
      diagramsList = Array.isArray(res.diagrams) ? res.diagrams : [];
      return diagramsList;
    } catch (error) {
      handleSessionMismatchOrExpired(error);
      throw error;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  async function saveCurrentDiagram({ title, asNew = false } = {}) {
    if (!user) {
      throw new Error('Debes iniciar sesión para guardar diagramas en tu cuenta.');
    }
    assertNotBusy('guardar el diagrama');

    const prepared = prepareJsonExport(editor.getDiagramModel());
    if (!prepared.isValid) {
      const msg = prepared.errors[0] || 'El diagrama actual supera los límites permitidos.';
      editor.reportFeedback('error', msg);
      throw new Error(msg);
    }

    const parsedDoc = JSON.parse(prepared.jsonText);
    const effectiveTitle = String(title ?? parsedDoc.name ?? '').trim();
    if (!effectiveTitle) {
      const msg = 'Introduce un nombre válido para el diagrama.';
      editor.reportFeedback('error', msg);
      throw new Error(msg);
    }
    parsedDoc.name = effectiveTitle;

    const formattedBytes = new TextEncoder().encode(JSON.stringify(parsedDoc, null, 2)).byteLength;
    if (formattedBytes > 2 * 1024 * 1024) {
      const msg = 'El documento con el título indicado supera el límite de 2 MiB.';
      editor.reportFeedback('error', msg);
      throw new Error(msg);
    }

    const opSessionEpoch = sessionEpoch;
    const opDocEpoch = documentEpoch;
    const expectedUserId = user.id;
    const targetCloudDiagram = activeCloudDiagram;
    const savedSnapshotSerialized = JSON.stringify(parsedDoc);

    inFlightCount += 1;
    notify();
    try {
      let savedRecord;
      if (targetCloudDiagram && !asNew) {
        const res = await apiClient.updateDiagram(targetCloudDiagram.id, {
          title: effectiveTitle,
          document: parsedDoc,
          expectedRevision: targetCloudDiagram.revision,
          expectedUserId
        });
        savedRecord = res.diagram;
      } else {
        const res = await apiClient.createDiagram({
          title: effectiveTitle,
          document: parsedDoc,
          expectedUserId
        });
        savedRecord = res.diagram;
      }

      if (opSessionEpoch !== sessionEpoch || opDocEpoch !== documentEpoch) {
        return savedRecord;
      }

      activeCloudDiagram = {
        id: savedRecord.id,
        title: savedRecord.title,
        diagramType: savedRecord.diagramType,
        revision: savedRecord.revision,
        updatedAt: savedRecord.updatedAt
      };
      lastPrivateOwnerId = expectedUserId;

      suppressDirtyTracking = true;
      try {
        editor.setDocumentName(savedRecord.title);
      } finally {
        suppressDirtyTracking = false;
      }

      lastCleanSerialized = savedSnapshotSerialized;
      recomputeDirty();

      editor.reportFeedback(
        'ok',
        targetCloudDiagram && !asNew
          ? `Diagrama "${savedRecord.title}" actualizado en tu cuenta (rev. ${savedRecord.revision}).`
          : `Diagrama "${savedRecord.title}" guardado en tu cuenta.`
      );
      return savedRecord;
    } catch (error) {
      handleSessionMismatchOrExpired(error);
      if (opSessionEpoch === sessionEpoch && opDocEpoch === documentEpoch) {
        const errMsg = error instanceof Error ? error.message : String(error);
        editor.reportFeedback(
          'error',
          `Error al guardar en la cuenta: ${errMsg}. Tu diagrama activo sigue intacto y puedes descargarlo como JSON.`
        );
      }
      throw error;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  async function openCloudDiagram(diagramId) {
    if (!user) {
      throw new Error('Debes iniciar sesión para abrir diagramas guardados.');
    }
    assertNotBusy('abrir el diagrama');

    const opSessionEpoch = sessionEpoch;
    const opDocEpoch = documentEpoch;
    const beforeOpenSerialized = JSON.stringify(editor.getDiagramModel().toJSON());

    inFlightCount += 1;
    notify();
    try {
      const res = await apiClient.getDiagram(diagramId);
      if (opSessionEpoch !== sessionEpoch || opDocEpoch !== documentEpoch) {
        return null;
      }

      const currentSerialized = JSON.stringify(editor.getDiagramModel().toJSON());
      if (currentSerialized !== beforeOpenSerialized) {
        editor.reportFeedback(
          'error',
          'Se detectaron cambios locales durante la apertura. Se conservaron tus cambios sin sobrescribir el lienzo.'
        );
        return null;
      }

      const record = res.diagram;
      const loaded = applyCleanDocumentLoad(record.document, {
        id: record.id,
        title: record.title,
        diagramType: record.diagramType,
        revision: record.revision,
        updatedAt: record.updatedAt
      });
      if (!loaded.isValid) {
        throw new Error(loaded.errors[0] || 'El diagrama recuperado no es válido.');
      }
      lastPrivateOwnerId = user.id;
      editor.reportFeedback('ok', `Diagrama "${record.title}" abierto desde tu cuenta.`);
      return record;
    } catch (error) {
      handleSessionMismatchOrExpired(error);
      if (opSessionEpoch === sessionEpoch) {
        const errMsg = error instanceof Error ? error.message : String(error);
        editor.reportFeedback('error', `No se pudo abrir el diagrama: ${errMsg}`);
      }
      throw error;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  async function deleteCloudDiagram(diagramId) {
    if (!user) {
      throw new Error('Debes iniciar sesión para eliminar diagramas.');
    }
    assertNotBusy('eliminar el diagrama');
    const opSessionEpoch = sessionEpoch;
    const expectedUserId = user.id;

    inFlightCount += 1;
    notify();
    try {
      await apiClient.deleteDiagram(diagramId, { expectedUserId });
      if (opSessionEpoch !== sessionEpoch) {
        return;
      }
      diagramsList = diagramsList.filter((item) => item.id !== diagramId);
      if (activeCloudDiagram && activeCloudDiagram.id === diagramId) {
        activeCloudDiagram = null;
        recomputeDirty();
      }
      editor.reportFeedback('ok', 'Diagrama eliminado de tu cuenta.');
    } catch (error) {
      handleSessionMismatchOrExpired(error);
      if (opSessionEpoch === sessionEpoch) {
        const errMsg = error instanceof Error ? error.message : String(error);
        editor.reportFeedback('error', `No se pudo eliminar el diagrama: ${errMsg}`);
      }
      throw error;
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      notify();
    }
  }

  editor.subscribe(syncDirtyFromEditor);

  return {
    getState,
    restoreSession,
    register,
    login,
    logout,
    refreshDiagrams,
    saveCurrentDiagram,
    openCloudDiagram,
    deleteCloudDiagram,
    detachCloudDocument
  };
}
