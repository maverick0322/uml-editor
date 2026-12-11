/**
 * Controlador de interfaz del espacio de trabajo (UML Studio):
 * - Menús desplegables accesibles (Archivo, Editar, Ver y Cuenta) con cierre por Escape/clic fuera.
 * - Pestañas del inspector derecho (Propiedades, Estructura, Validación) sin destruir formularios.
 * - Contracción y expansión de paneles laterales para maximizar el Canvas.
 * - Notificaciones discretas (toast) accesibles y alternancia de visibilidad de contraseña.
 */

export function bindWorkspaceChrome({
  doc = document,
  onResizeCanvas = () => {}
} = {}) {
  const workspace = doc.querySelector('.app-workspace');
  const btnCollapsePalette = doc.getElementById('btn-collapse-palette');
  const btnExpandPalette = doc.getElementById('btn-expand-palette');
  const btnCollapseInspector = doc.getElementById('btn-collapse-inspector');
  const btnExpandInspector = doc.getElementById('btn-expand-inspector');

  // 1. Menús desplegables mutuamente excluyentes
  const menuBindings = [
    { triggerId: 'menu-trigger-file', panelId: 'menu-panel-file' },
    { triggerId: 'menu-trigger-edit', panelId: 'menu-panel-edit' },
    { triggerId: 'menu-trigger-view', panelId: 'menu-panel-view' },
    { triggerId: 'btn-account-menu', panelId: 'account-dropdown' }
  ]
    .map(({ triggerId, panelId }) => ({
      trigger: doc.getElementById(triggerId),
      panel: doc.getElementById(panelId)
    }))
    .filter((entry) => entry.trigger && entry.panel);

  function closeAllMenus(restoreFocusTrigger = null) {
    for (const { trigger, panel } of menuBindings) {
      panel.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    }
    if (restoreFocusTrigger && typeof restoreFocusTrigger.focus === 'function') {
      restoreFocusTrigger.focus();
    }
  }

  for (const { trigger, panel } of menuBindings) {
    trigger.addEventListener('click', (event) => {
      event.stopPropagation();
      const wasOpen = !panel.hidden;
      closeAllMenus();
      if (!wasOpen) {
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
      }
    });

    panel.addEventListener('click', (event) => {
      if (event.target && event.target.closest && event.target.closest('.menu-item-btn')) {
        closeAllMenus();
      }
    });
  }

  doc.addEventListener('click', (event) => {
    const insideMenu =
      event.target &&
      event.target.closest &&
      event.target.closest('.menu-wrapper');
    if (!insideMenu) {
      closeAllMenus();
    }
  });

  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const openEntry = menuBindings.find((entry) => !entry.panel.hidden);
      if (openEntry) {
        closeAllMenus(openEntry.trigger);
      }
    }
  });

  // 2. Pestañas del inspector derecho (sin destruir el DOM de los formularios)
  const tabBindings = [
    { tabId: 'tab-inspector-properties', panelId: 'tabpanel-properties' },
    { tabId: 'tab-inspector-structure', panelId: 'tabpanel-structure' },
    { tabId: 'tab-inspector-validation', panelId: 'tabpanel-validation' }
  ]
    .map(({ tabId, panelId }) => ({
      tab: doc.getElementById(tabId),
      panel: doc.getElementById(panelId)
    }))
    .filter((entry) => entry.tab && entry.panel);

  function activateInspectorTab(targetTabId) {
    for (const { tab, panel } of tabBindings) {
      const isActive = tab.id === targetTabId;
      tab.setAttribute('aria-selected', String(isActive));
      panel.hidden = !isActive;
    }
  }

  for (const { tab } of tabBindings) {
    tab.addEventListener('click', () => activateInspectorTab(tab.id));
  }

  // 3. Contracción / expansión de paneles laterales
  function syncPanelButtons() {
    if (!workspace) {
      return;
    }
    const paletteCollapsed = workspace.classList.contains('workspace-palette-collapsed');
    const inspectorCollapsed = workspace.classList.contains('workspace-inspector-collapsed');

    if (btnExpandPalette) {
      btnExpandPalette.hidden = !paletteCollapsed;
    }
    if (btnExpandInspector) {
      btnExpandInspector.hidden = !inspectorCollapsed;
    }
  }

  function setPaletteCollapsed(collapsed) {
    if (!workspace) {
      return;
    }
    workspace.classList.toggle('workspace-palette-collapsed', Boolean(collapsed));
    syncPanelButtons();
    onResizeCanvas();
  }

  function setInspectorCollapsed(collapsed) {
    if (!workspace) {
      return;
    }
    workspace.classList.toggle('workspace-inspector-collapsed', Boolean(collapsed));
    syncPanelButtons();
    onResizeCanvas();
  }

  if (btnCollapsePalette) {
    btnCollapsePalette.addEventListener('click', () => setPaletteCollapsed(true));
  }
  if (btnExpandPalette) {
    btnExpandPalette.addEventListener('click', () => setPaletteCollapsed(false));
  }
  if (btnCollapseInspector) {
    btnCollapseInspector.addEventListener('click', () => setInspectorCollapsed(true));
  }
  if (btnExpandInspector) {
    btnExpandInspector.addEventListener('click', () => setInspectorCollapsed(false));
  }

  // 4. Alternar visibilidad de contraseña en diálogo de autenticación
  const btnTogglePassword = doc.getElementById('btn-toggle-auth-password');
  const authPasswordInput = doc.getElementById('auth-password-input');
  if (btnTogglePassword && authPasswordInput) {
    btnTogglePassword.addEventListener('click', () => {
      const isHidden = authPasswordInput.type === 'password';
      authPasswordInput.type = isHidden ? 'text' : 'password';
      btnTogglePassword.textContent = isHidden ? 'Ocultar' : 'Mostrar';
      btnTogglePassword.setAttribute('aria-pressed', String(isHidden));
    });
  }

  // 5. Notificación discreta (toast) accesible
  const toastEl = doc.getElementById('toast-notification');
  let toastTimer = null;

  function showToast(level, message) {
    if (!toastEl || !message) {
      return;
    }
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    toastEl.textContent = message;
    toastEl.className =
      level === 'error'
        ? 'toast-notification toast-error'
        : level === 'ok'
          ? 'toast-notification toast-ok'
          : 'toast-notification';
    toastEl.hidden = false;

    const durationMs = level === 'error' ? 7500 : 3500;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, durationMs);
  }

  syncPanelButtons();

  return {
    closeAllMenus,
    activateInspectorTab,
    setPaletteCollapsed,
    setInspectorCollapsed,
    showToast
  };
}
