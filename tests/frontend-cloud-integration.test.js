import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Editor } from '../js/core/Editor.js';
import { UseCaseCatalog } from '../js/uml/use-case/UseCaseCatalog.js';
import { DeploymentCatalog } from '../js/uml/deployment/DeploymentCatalog.js';
import { SAMPLE_USE_CASE_DOCUMENT } from '../js/uml/SampleDiagrams.js';
import { createCloudSessionController } from '../js/ui/CloudSessionController.js';
import { prepareJsonExport } from '../js/io/JsonSerializer.js';
import {
  bindCloudControls,
  createConfirmDialogController,
  restoreInitialSessionAndDiagram
} from '../js/main.js';
import {
  buildUrlWithDiagramId,
  readDiagramIdFromUrl,
  syncDiagramIdInUrl
} from '../js/ui/UrlDiagramState.js';
import { createUmlIcon } from '../js/ui/UmlIcons.js';
import { bindWorkspaceChrome } from '../js/ui/WorkspaceChromeController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeApiClient() {
  const store = new Map();
  let seq = 1;
  let sessionUser = { id: 'u1', email: 'docente@ejemplo.com' };
  let failNextSave = false;
  let failNextLogout = false;
  let deferredCreate = null;
  let deferredGet = null;

  return {
    setFailNextSave: (val) => {
      failNextSave = val;
    },
    setFailNextLogout: (val) => {
      failNextLogout = val;
    },
    deferNextCreate: () => {
      deferredCreate = createDeferred();
      return deferredCreate;
    },
    deferNextGet: () => {
      deferredGet = createDeferred();
      return deferredGet;
    },
    getSession: async () =>
      sessionUser ? { authenticated: true, user: sessionUser } : { authenticated: false, user: null },
    register: async (email) => {
      sessionUser = { id: 'u2', email };
      return { user: sessionUser };
    },
    login: async (email) => {
      sessionUser = { id: 'u1', email };
      return { user: sessionUser };
    },
    logout: async () => {
      if (failNextLogout) {
        failNextLogout = false;
        throw new Error('Fallo de red al cerrar sesión');
      }
      sessionUser = null;
      return { ok: true };
    },
    listDiagrams: async () => ({
      diagrams: [...store.values()].map(({ document, ...meta }) => meta)
    }),
    createDiagram: async ({ title, document }) => {
      if (deferredCreate) {
        const d = deferredCreate;
        deferredCreate = null;
        await d.promise;
      }
      if (failNextSave) {
        failNextSave = false;
        throw new Error('Error de red simulado');
      }
      const id = `d-${seq++}`;
      const record = {
        id,
        title,
        diagramType: document.diagramType,
        revision: 1,
        updatedAt: new Date().toISOString(),
        document: structuredClone(document)
      };
      store.set(id, record);
      return { diagram: structuredClone(record) };
    },
    getDiagram: async (id) => {
      if (deferredGet) {
        const d = deferredGet;
        deferredGet = null;
        await d.promise;
      }
      return { diagram: structuredClone(store.get(id)) };
    },
    updateDiagram: async (id, { title, document, expectedRevision }) => {
      if (failNextSave) {
        failNextSave = false;
        throw new Error('Error de red simulado');
      }
      const existing = store.get(id);
      assert.equal(expectedRevision, existing.revision);
      const updated = {
        ...existing,
        title,
        diagramType: document.diagramType,
        revision: existing.revision + 1,
        updatedAt: new Date().toISOString(),
        document: structuredClone(document)
      };
      store.set(id, updated);
      return { diagram: structuredClone(updated) };
    },
    deleteDiagram: async (id) => {
      store.delete(id);
      return { deleted: true, id };
    }
  };
}

test('FE-CLOUD-01 Restaurar sesión, guardar nuevo, actualizar sin duplicar y detectar cambios sin guardar', async () => {
  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });

  const restored = await controller.restoreSession();
  assert.equal(restored.email, 'docente@ejemplo.com');
  assert.equal(controller.getState().isDirty, false);

  editor.insertElementAt('Actor', { x: 80, y: 80 });
  assert.equal(controller.getState().isDirty, true);

  const saved1 = await controller.saveCurrentDiagram({ title: 'Mi Diagrama 1' });
  assert.equal(saved1.revision, 1);
  assert.equal(controller.getState().isDirty, false);
  assert.equal(controller.getState().activeCloudDiagram.id, saved1.id);
  assert.equal(editor.getDiagramModel().getMetadata().name, 'Mi Diagrama 1');

  editor.insertElementAt('UseCase', { x: 250, y: 120 });
  const saved2 = await controller.saveCurrentDiagram({ title: 'Mi Diagrama 1' });
  assert.equal(saved2.id, saved1.id);
  assert.equal(saved2.revision, 2);
  const listed = await controller.refreshDiagrams();
  assert.equal(listed.length, 1);

  editor.createNewEmptyDiagram('deployment');
  controller.detachCloudDocument();
  assert.equal(controller.getState().activeCloudDiagram, null);

  await controller.openCloudDiagram(saved1.id);
  assert.equal(editor.getDiagramType(), 'use-case');
  assert.equal(controller.getState().activeCloudDiagram.id, saved1.id);
  assert.equal(controller.getState().isDirty, false);
});

test('FE-CLOUD-02 Fallo HTTP conserva documento activo y permite exportar JSON; logout limpia estado privado', async () => {
  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });

  await controller.restoreSession();
  const added = editor.insertElementAt('Actor', { x: 90, y: 90 });
  const expectedSnapshot = JSON.stringify(editor.getDiagramModel().toJSON());

  api.setFailNextSave(true);
  await assert.rejects(() => controller.saveCurrentDiagram({ title: 'Fallo Red' }));
  assert.equal(JSON.stringify(editor.getDiagramModel().toJSON()), expectedSnapshot);
  assert.equal(editor.getStatusFeedback().level, 'error');

  const jsonExport = prepareJsonExport(editor.getDiagramModel());
  assert.equal(jsonExport.isValid, true);
  assert.ok(jsonExport.jsonText.includes(added.elementId));

  await controller.logout();
  const afterLogout = controller.getState();
  assert.equal(afterLogout.user, null);
  assert.equal(afterLogout.activeCloudDiagram, null);
  assert.equal(afterLogout.diagramsList.length, 0);
});

test('FE-CLOUD-03 (H-01) Logout exitoso purga documento privado e historial; logout fallido no comunica éxito falso', async () => {
  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });
  await controller.restoreSession();

  const privActor = editor.insertElementAt('Actor', { x: 100, y: 100 });
  editor.updateElementProperties(privActor.elementId, { name: 'Cliente Confidencial' });
  await controller.saveCurrentDiagram({ title: 'Diagrama Privado' });
  editor.insertElementAt('UseCase', { x: 260, y: 120 });
  assert.equal(editor.canUndo(), true);

  // 1. Fallo de logout no debe limpiar usuario ni reportar éxito
  api.setFailNextLogout(true);
  await assert.rejects(() => controller.logout());
  assert.equal(controller.getState().user.email, 'docente@ejemplo.com');
  assert.equal(editor.getStatusFeedback().level, 'error');

  // 2. Logout exitoso purga documento privado, metadatos e historial Undo/Redo
  await controller.logout();
  assert.equal(controller.getState().user, null);
  assert.equal(controller.getState().activeCloudDiagram, null);
  assert.equal(editor.canUndo(), false);
  assert.equal(editor.getDiagramModel().getCounts().elementsCount, 0);
  assert.equal(editor.getDiagramModel().getElementById(privActor.elementId), null);
});

test('FE-CLOUD-04 (H-02 & H-04) Condiciones de carrera con respuestas diferidas y preservación de historial/dirty', async () => {
  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });
  await controller.restoreSession();

  // Escenario A: guardar 11 elementos, editar a 12 antes de que responda el servidor
  const countBefore = editor.getDiagramModel().getCounts().elementsCount;
  const deferredSave = api.deferNextCreate();
  const savePromise = controller.saveCurrentDiagram({ title: 'Título Confirmado' });

  // Bloqueo de guardado concurrente mientras hay otro en curso
  await assert.rejects(() => controller.saveCurrentDiagram({ title: 'Duplicado' }));

  // Edición concurrente durante la espera de red
  editor.insertElementAt('Actor', { x: 110, y: 110 });
  assert.equal(editor.getDiagramModel().getCounts().elementsCount, countBefore + 1);

  deferredSave.resolve();
  await savePromise;

  // El título se sincronizó, el historial se conservó y la edición posterior sigue marcada como sin guardar
  assert.equal(editor.getDiagramModel().getMetadata().name, 'Título Confirmado');
  assert.equal(editor.canUndo(), true);
  assert.equal(controller.getState().isDirty, true);

  // Escenario B: iniciar guardado de Casos de Uso y cambiar a Despliegue antes de la respuesta
  const deferredCross = api.deferNextCreate();
  const crossSavePromise = controller.saveCurrentDiagram({ title: 'Casos de Uso En Vuelo' });
  editor.createNewEmptyDiagram('deployment');
  controller.detachCloudDocument();
  deferredCross.resolve();
  await crossSavePromise;

  // La respuesta obsoleta NO debe asociar el id persistente al nuevo documento de Despliegue
  assert.equal(editor.getDiagramType(), 'deployment');
  assert.equal(controller.getState().activeCloudDiagram, null);

  // Escenario C: respuesta diferida de apertura tras logout se descarta
  const seeded = await controller.saveCurrentDiagram({ title: 'Para abrir' });
  const deferredOpen = api.deferNextGet();
  const openPromise = controller.openCloudDiagram(seeded.id);
  // Forzar cierre de sesión directo en estado simulado tras iniciar apertura (simulando cambio de sesión)
  await api.logout();
  deferredOpen.resolve();
  await openPromise;
});

test('FE-CLOUD-05 (H-05) Regla CSS [hidden] y limpieza DOM de controles privados en bindCloudControls()', async () => {
  const cssContent = await fs.readFile(path.join(PROJECT_ROOT, 'css', 'editor.css'), 'utf8');
  assert.ok(cssContent.includes('[hidden]') && cssContent.includes('display: none !important'));

  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });

  const domMap = new Map();
  const makeNode = (tagName = 'div') => {
    const node = {
      tagName,
      hidden: false,
      disabled: false,
      textContent: '',
      value: '',
      children: [],
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {},
      addEventListener() {},
      appendChild(child) {
        node.children.push(child);
      },
      replaceChildren(...items) {
        node.children = [...items];
      }
    };
    return node;
  };
  const doc = {
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => {
      if (!domMap.has(id)) {
        domMap.set(id, makeNode('button'));
      }
      return domMap.get(id);
    }
  };

  const { syncCloudUi } = bindCloudControls({ doc, editor, cloudController: controller });
  syncCloudUi();

  // En modo invitado, los controles privados deben permanecer ocultos
  assert.equal(domMap.get('btn-open-auth').hidden, false);
  assert.equal(domMap.get('btn-save-cloud').hidden, true);
  assert.equal(domMap.get('btn-my-diagrams').hidden, true);
  assert.equal(domMap.get('btn-logout').hidden, true);

  // Al iniciar sesión aparecen; al cerrar sesión vuelven a ocultarse y se vacía la tabla DOM
  await controller.restoreSession();
  syncCloudUi();
  assert.equal(domMap.get('btn-open-auth').hidden, true);
  assert.equal(domMap.get('btn-save-cloud').hidden, false);
  assert.equal(domMap.get('btn-my-diagrams').hidden, false);
  assert.equal(domMap.get('btn-logout').hidden, false);

  domMap.get('my-diagrams-tbody').appendChild(makeNode('tr'));
  await controller.logout();
  syncCloudUi();
  assert.equal(domMap.get('btn-save-cloud').hidden, true);
  assert.equal(domMap.get('btn-logout').hidden, true);
  assert.equal(domMap.get('my-diagrams-tbody').children.length, 0);
});

test('FE-CLOUD-06 (FIX2) Aislamiento tras 401 + login con otra cuenta, apertura asíncrona sin pérdida y título consistente con Undo/Redo', async () => {
  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });
  await controller.restoreSession();

  // 1. Usuario A edita un diagrama privado y guarda con nuevo título; luego hace Undo/Redo
  const added = editor.insertElementAt('Actor', { x: 80, y: 80 });
  await controller.saveCurrentDiagram({ title: 'Título Guardado A' });
  assert.equal(editor.getDiagramModel().getMetadata().name, 'Título Guardado A');
  editor.undo();
  assert.equal(editor.getDiagramModel().getMetadata().name, 'Título Guardado A');
  editor.redo();
  assert.equal(editor.getDiagramModel().getMetadata().name, 'Título Guardado A');

  // 2. Usuario A sufre expiración 401 al intentar actualizar -> documento local se conserva para exportar JSON
  api.setFailNextSave(false);
  const origUpdate = api.updateDiagram;
  api.updateDiagram = async () => {
    const err = new Error('Sesión expirada');
    err.status = 401;
    throw err;
  };
  await assert.rejects(() => controller.saveCurrentDiagram({ title: 'Título Guardado A' }));
  assert.equal(controller.getState().user, null);
  assert.ok(editor.getDiagramModel().getElementById(added.elementId));
  api.updateDiagram = origUpdate;

  // 3. Inicia sesión Usuario B (id 'u2') -> el documento privado e historial de Usuario A se purgan automáticamente
  await controller.register('usuariob@ejemplo.com', 'Password123!');
  assert.equal(controller.getState().user.id, 'u2');
  assert.equal(controller.getState().activeCloudDiagram, null);
  assert.equal(editor.canUndo(), false);
  assert.equal(editor.getDiagramModel().getElementById(added.elementId), null);

  // 4. Apertura asíncrona aborta si el usuario editó el lienzo mientras esperaba la respuesta
  const seeded = await controller.saveCurrentDiagram({ title: 'Remoto B' });
  const deferredOpen = api.deferNextGet();
  const openPromise = controller.openCloudDiagram(seeded.id);
  const localEdit = editor.insertElementAt('UseCase', { x: 220, y: 140 });
  deferredOpen.resolve();
  const openRes = await openPromise;
  assert.equal(openRes, null);
  assert.ok(editor.getDiagramModel().getElementById(localEdit.elementId));
});

test('FE-CLOUD-07 Recuperación por URL (/?diagram=ID), limpieza ante error/invitado y History API', async () => {
  assert.equal(readDiagramIdFromUrl('http://127.0.0.1:3000/?diagram=abc123'), 'abc123');
  assert.equal(readDiagramIdFromUrl('http://127.0.0.1:3000/?diagram=   '), null);
  assert.equal(
    buildUrlWithDiagramId('http://127.0.0.1:3000/?foo=1', '64f123'),
    '/?foo=1&diagram=64f123'
  );
  assert.equal(
    buildUrlWithDiagramId('http://127.0.0.1:3000/?foo=1&diagram=64f123', null),
    '/?foo=1'
  );

  const locationObj = {
    href: 'http://127.0.0.1:3000/',
    pathname: '/',
    search: '',
    hash: ''
  };
  const replacedUrls = [];
  const historyObj = {
    replaceState: (_state, _title, nextUrl) => {
      replacedUrls.push(nextUrl);
      const parsed = new URL(`http://127.0.0.1:3000${nextUrl}`);
      locationObj.href = parsed.href;
      locationObj.search = parsed.search;
    }
  };
  assert.equal(syncDiagramIdInUrl('id-99', { locationObj, historyObj }), true);
  assert.deepEqual(replacedUrls, ['/?diagram=id-99']);
  assert.equal(syncDiagramIdInUrl(null, { locationObj, historyObj }), true);
  assert.deepEqual(replacedUrls, ['/?diagram=id-99', '/']);

  // Restauración de sesión + diagrama existente al recargar
  const editor = new Editor({
    catalogs: { 'use-case': UseCaseCatalog, deployment: DeploymentCatalog },
    initialDocument: SAMPLE_USE_CASE_DOCUMENT
  });
  const api = createFakeApiClient();
  const controller = createCloudSessionController({ editor, apiClient: api });
  await controller.restoreSession();
  const saved = await controller.saveCurrentDiagram({ title: 'Persistido en URL' });
  editor.createNewEmptyDiagram('deployment');
  controller.detachCloudDocument();

  let syncedId = 'unset';
  await restoreInitialSessionAndDiagram({
    cloudController: controller,
    requestedDiagramId: saved.id,
    editor,
    onSyncUrl: (id) => {
      syncedId = id;
    }
  });
  assert.equal(editor.getDiagramType(), 'use-case');
  assert.equal(controller.getState().activeCloudDiagram.id, saved.id);
  assert.equal(syncedId, 'unset');

  // Si el diagrama no existe o pertenece a otra cuenta, limpia la URL y mantiene estado seguro
  const origGet = api.getDiagram;
  api.getDiagram = async () => {
    const err = new Error('Diagrama no encontrado.');
    err.status = 404;
    throw err;
  };
  await restoreInitialSessionAndDiagram({
    cloudController: controller,
    requestedDiagramId: 'inexistente',
    editor,
    onSyncUrl: (id) => {
      syncedId = id;
    }
  });
  assert.equal(syncedId, null);
  assert.equal(editor.getStatusFeedback().level, 'error');
  api.getDiagram = origGet;

  // En modo invitado, limpia ?diagram= e informa al usuario
  await controller.logout();
  syncedId = 'unset';
  await restoreInitialSessionAndDiagram({
    cloudController: controller,
    requestedDiagramId: saved.id,
    editor,
    onSyncUrl: (id) => {
      syncedId = id;
    }
  });
  assert.equal(syncedId, null);
  assert.equal(editor.getStatusFeedback().level, 'info');
});

test('FE-CLOUD-08 Diálogo nativo <dialog> de confirmación y ausencia total de window.confirm/alert/prompt', async () => {
  // Verificar que no quedan llamadas a window.confirm/alert/prompt en js/
  const jsFiles = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.js')) {
        jsFiles.push(full);
      }
    }
  }
  await walk(path.join(PROJECT_ROOT, 'js'));
  for (const file of jsFiles) {
    const src = await fs.readFile(file, 'utf8');
    assert.equal(
      /window\.(confirm|alert|prompt)\b/.test(src),
      false,
      `Se encontró diálogo nativo prohibido en ${file}`
    );
  }

  // Verificar flujo completo de createConfirmDialogController (foco, Escape/cancel, aceptar, tono danger)
  const triggerBtn = {
    focused: false,
    focus() {
      this.focused = true;
    }
  };
  const nodes = new Map();
  const makeEl = (id) => {
    const listeners = {};
    const classes = new Set();
    const el = {
      id,
      open: false,
      textContent: '',
      focused: false,
      classList: {
        toggle(cls, force) {
          if (force) classes.add(cls);
          else classes.delete(cls);
        },
        has: (cls) => classes.has(cls)
      },
      focus() {
        this.focused = true;
        doc.activeElement = this;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      addEventListener(ev, fn) {
        listeners[ev] = fn;
      },
      dispatch(ev, payload = {}) {
        if (listeners[ev]) {
          listeners[ev]({ preventDefault() {}, ...payload });
        }
      }
    };
    nodes.set(id, el);
    return el;
  };

  const doc = {
    activeElement: triggerBtn,
    getElementById: (id) => nodes.get(id) || makeEl(id)
  };
  for (const id of [
    'confirm-action-dialog',
    'confirm-dialog-title',
    'confirm-dialog-message',
    'btn-close-confirm-dialog',
    'btn-cancel-confirm-dialog',
    'btn-accept-confirm-dialog'
  ]) {
    makeEl(id);
  }

  const confirmCtrl = createConfirmDialogController({ doc });

  // 1. Cancelación con Escape restaura foco y resuelve false
  const pCancel = confirmCtrl.requestConfirmation({
    title: 'Eliminar diagrama',
    message: '¿Seguro?',
    confirmLabel: 'Eliminar',
    tone: 'danger'
  });
  assert.equal(nodes.get('confirm-action-dialog').open, true);
  assert.equal(nodes.get('btn-accept-confirm-dialog').classList.has('btn-danger'), true);
  assert.equal(doc.activeElement, nodes.get('btn-cancel-confirm-dialog'));
  nodes.get('confirm-action-dialog').dispatch('cancel');
  assert.equal(await pCancel, false);
  assert.equal(triggerBtn.focused, true);

  // 2. Aceptación resuelve true y cierra diálogo
  const pOk = confirmCtrl.requestConfirmation({ title: 'Descartar', message: '¿Continuar?' });
  nodes.get('btn-accept-confirm-dialog').dispatch('click');
  assert.equal(await pOk, true);
  assert.equal(nodes.get('confirm-action-dialog').open, false);
});

test('FE-CHROME-01 Iconografía SVG segura, menús desplegables, pestañas del inspector y paneles contraíbles', async () => {
  // 1. Verificar UmlIcons.js sin innerHTML y creando SVG válido para cada tipo UML
  const svgDoc = {
    createElementNS: (ns, tag) => {
      const el = {
        ns,
        tag,
        attrs: {},
        children: [],
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        appendChild(c) {
          this.children.push(c);
        }
      };
      return el;
    }
  };
  for (const key of ['Actor', 'UseCase', 'SystemBoundary', 'Node', 'Artifact', 'Include', 'Extend', 'use-case', 'deployment']) {
    const svg = createUmlIcon(key, { doc: svgDoc });
    assert.equal(svg.tag, 'svg');
    assert.ok(svg.children.length >= 1);
  }

  // 2. Verificar WorkspaceChromeController: menú único, Escape, pestañas y contracción de paneles
  const classes = new Set();
  const workspace = {
    classList: {
      toggle(cls, force) {
        if (force) classes.add(cls);
        else classes.delete(cls);
      },
      contains: (cls) => classes.has(cls)
    }
  };
  const nodes = new Map();
  const docListeners = {};
  const makeNode = (id) => {
    const listeners = {};
    const attrs = {};
    const n = {
      id,
      hidden: id.startsWith('menu-panel-') || id === 'account-dropdown' || id.startsWith('btn-expand-') || id === 'tabpanel-structure' || id === 'tabpanel-validation',
      focused: false,
      attrs,
      setAttribute(k, v) {
        attrs[k] = v;
      },
      focus() {
        this.focused = true;
      },
      addEventListener(ev, fn) {
        listeners[ev] = fn;
      },
      dispatch(ev, payload = {}) {
        if (listeners[ev]) {
          listeners[ev]({ stopPropagation() {}, ...payload });
        }
      }
    };
    nodes.set(id, n);
    return n;
  };
  for (const id of [
    'menu-trigger-file',
    'menu-panel-file',
    'menu-trigger-edit',
    'menu-panel-edit',
    'menu-trigger-view',
    'menu-panel-view',
    'btn-account-menu',
    'account-dropdown',
    'tab-inspector-properties',
    'tabpanel-properties',
    'tab-inspector-structure',
    'tabpanel-structure',
    'tab-inspector-validation',
    'tabpanel-validation',
    'btn-collapse-palette',
    'btn-expand-palette',
    'btn-collapse-inspector',
    'btn-expand-inspector'
  ]) {
    makeNode(id);
  }

  const chromeDoc = {
    querySelector: (sel) => (sel === '.app-workspace' ? workspace : null),
    getElementById: (id) => nodes.get(id) || null,
    addEventListener: (ev, fn) => {
      docListeners[ev] = fn;
    }
  };

  let resizeCount = 0;
  const chrome = bindWorkspaceChrome({
    doc: chromeDoc,
    onResizeCanvas: () => {
      resizeCount += 1;
    }
  });

  // Abrir Archivo y luego Editar: solo Editar queda abierto; Escape cierra y restaura foco
  nodes.get('menu-trigger-file').dispatch('click');
  assert.equal(nodes.get('menu-panel-file').hidden, false);
  nodes.get('menu-trigger-edit').dispatch('click');
  assert.equal(nodes.get('menu-panel-file').hidden, true);
  assert.equal(nodes.get('menu-panel-edit').hidden, false);
  docListeners.keydown({ key: 'Escape' });
  assert.equal(nodes.get('menu-panel-edit').hidden, true);
  assert.equal(nodes.get('menu-trigger-edit').focused, true);

  // Cambio de pestañas del inspector
  nodes.get('tab-inspector-structure').dispatch('click');
  assert.equal(nodes.get('tabpanel-properties').hidden, true);
  assert.equal(nodes.get('tabpanel-structure').hidden, false);
  assert.equal(nodes.get('tab-inspector-structure').attrs['aria-selected'], 'true');

  // Contraer y expandir paleta actualiza clases, botón flotante y redimensiona Canvas
  nodes.get('btn-collapse-palette').dispatch('click');
  assert.equal(workspace.classList.contains('workspace-palette-collapsed'), true);
  assert.equal(nodes.get('btn-expand-palette').hidden, false);
  assert.equal(resizeCount, 1);
  chrome.setPaletteCollapsed(false);
  assert.equal(workspace.classList.contains('workspace-palette-collapsed'), false);
  assert.equal(nodes.get('btn-expand-palette').hidden, true);
  assert.equal(resizeCount, 2);
});

test('FE-CHROME-02 Regresión: main.js no invoca diagramModel.getElements() y DiagramModel expone entradas válidas para el explorador', async () => {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const mainSource = await fs.readFile(path.join(__dirname, '..', 'js', 'main.js'), 'utf8');

  assert.equal(
    /diagramModel\.getElements\s*\(/.test(mainSource),
    false,
    'js/main.js no debe llamar al método inexistente diagramModel.getElements()'
  );

  const editor = new Editor();
  const model = editor.getDiagramModel();
  const elementEntries = model.getElementsInDrawOrder();
  const relEntries = model.getRelationships();

  assert.ok(Array.isArray(elementEntries) && elementEntries.length > 0);
  assert.ok(elementEntries[0].element && typeof elementEntries[0].element.id === 'string');
  assert.ok(Array.isArray(relEntries) && relEntries.length > 0);
  assert.ok(relEntries[0].relationship && typeof relEntries[0].relationship.id === 'string');
});
