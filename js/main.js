/**
 * Punto de entrada de la aplicación web — Incrementos UML-01 y UML-02.
 *
 * Inicializa `Editor`, `CanvasRenderer` e `InteractionManager`, conecta las herramientas
 * de inserción de elementos de la paleta lateral, sincroniza la selección entre el Canvas
 * y el panel de propiedades HTML y gestiona la edición validada y eliminación de elementos
 * empleando exclusivamente controles nativos y `textContent` (prevención XSS — RNF-06).
 */

import { Editor } from './core/Editor.js';
import { CanvasRenderer } from './canvas/CanvasRenderer.js';
import { InteractionManager } from './canvas/InteractionManager.js';
import {
  MAX_JSON_FILE_BYTES,
  buildSafeJsonFilename,
  parseAndValidateDiagramJson,
  prepareJsonExport,
  serializeDiagramToJson
} from './io/JsonSerializer.js';
import {
  buildSafePngFilename,
  exportDiagramToPngBlob
} from './io/PngExporter.js';
import { createApiClient } from './io/ApiClient.js';
import { createCloudSessionController } from './ui/CloudSessionController.js';
import { readDiagramIdFromUrl, syncDiagramIdInUrl } from './ui/UrlDiagramState.js';
import { createUmlIcon } from './ui/UmlIcons.js';
import { bindWorkspaceChrome } from './ui/WorkspaceChromeController.js';

export const ACCESSIBLE_PAN_STEP_PX = 80;

function parseIntegerPixelValue(rawValue, { allowNegative = true, min = -Infinity } = {}) {
  const trimmed = String(rawValue ?? '').trim();
  if (trimmed.length === 0 || !/^-?\d+$/.test(trimmed)) {
    return { isValid: false };
  }
  const numeric = Number(trimmed);
  if (!Number.isSafeInteger(numeric)) {
    return { isValid: false };
  }
  if (!allowNegative && numeric < 0) {
    return { isValid: false };
  }
  if (numeric < min) {
    return { isValid: false };
  }
  return { isValid: true, value: numeric };
}

/**
 * Conecta los controles HTML accesibles de posición (X/Y) y dimensiones (Ancho/Alto)
 * al controlador `Editor`, reutilizando `commitMoveElement` y `commitResizeElement`.
 *
 * @param {{ doc?: Document, editor: Editor }} params
 */
export function bindElementGeometryControls({ doc = document, editor }) {
  const inputX = doc.getElementById('prop-geom-x');
  const inputY = doc.getElementById('prop-geom-y');
  const inputWidth = doc.getElementById('prop-geom-width');
  const inputHeight = doc.getElementById('prop-geom-height');
  const btnApplyPosition = doc.getElementById('btn-apply-position');
  const btnApplySize = doc.getElementById('btn-apply-size');
  const readonlyNote = doc.getElementById('prop-geom-readonly-note');

  let lastGeomSignature = '';

  function syncGeometryFields(selectedElement) {
    if (!selectedElement || !inputX || !inputY || !inputWidth || !inputHeight) {
      return;
    }
    const view = editor.getDiagramModel().getElementView(selectedElement.id);
    if (!view) {
      return;
    }
    const catalog = editor.getActiveCatalog();
    const descriptor = catalog && catalog.elements ? catalog.elements[selectedElement.type] : null;
    const isResizable = Boolean(descriptor && descriptor.resizable !== false);

    const nextSignature = `${selectedElement.id}:${view.x}:${view.y}:${view.width}:${view.height}:${isResizable}`;
    inputWidth.readOnly = !isResizable;
    inputHeight.readOnly = !isResizable;
    if (btnApplySize) {
      btnApplySize.disabled = !isResizable;
    }
    if (readonlyNote) {
      readonlyNote.hidden = isResizable;
    }

    if (nextSignature !== lastGeomSignature) {
      if (doc.activeElement !== inputX) {
        inputX.value = String(view.x);
      }
      if (doc.activeElement !== inputY) {
        inputY.value = String(view.y);
      }
      if (doc.activeElement !== inputWidth) {
        inputWidth.value = String(view.width);
      }
      if (doc.activeElement !== inputHeight) {
        inputHeight.value = String(view.height);
      }
      lastGeomSignature = nextSignature;
    }
  }

  function resetGeometrySignature() {
    lastGeomSignature = '';
  }

  if (btnApplyPosition) {
    btnApplyPosition.addEventListener('click', () => {
      const selectedId = editor.getSelectedEntityId();
      const view = selectedId ? editor.getDiagramModel().getElementView(selectedId) : null;
      if (!selectedId || !view || !inputX || !inputY) {
        return;
      }
      const parsedX = parseIntegerPixelValue(inputX.value, { allowNegative: true });
      const parsedY = parseIntegerPixelValue(inputY.value, { allowNegative: true });
      if (!parsedX.isValid || !parsedY.isValid) {
        editor.reportFeedback(
          'error',
          'Posición inválida: introduce números enteros finitos para X e Y.'
        );
        return;
      }
      const dx = parsedX.value - view.x;
      const dy = parsedY.value - view.y;
      const result = editor.commitMoveElement(selectedId, { dx, dy });
      if (result.isValid) {
        inputX.value = String(view.x + dx);
        inputY.value = String(view.y + dy);
      }
    });
  }

  if (btnApplySize) {
    btnApplySize.addEventListener('click', () => {
      const selectedId = editor.getSelectedEntityId();
      const diagramModel = editor.getDiagramModel();
      const element = selectedId ? diagramModel.getElementById(selectedId) : null;
      const view = selectedId ? diagramModel.getElementView(selectedId) : null;
      if (!selectedId || !element || !view || !inputWidth || !inputHeight) {
        return;
      }
      const catalog = editor.getActiveCatalog();
      const descriptor = catalog && catalog.elements ? catalog.elements[element.type] : null;
      if (!descriptor || descriptor.resizable === false) {
        editor.reportFeedback(
          'error',
          `El elemento "${element.type}" no admite redimensionamiento.`
        );
        return;
      }
      const parsedW = parseIntegerPixelValue(inputWidth.value, { allowNegative: false, min: 1 });
      const parsedH = parseIntegerPixelValue(inputHeight.value, { allowNegative: false, min: 1 });
      if (!parsedW.isValid || !parsedH.isValid) {
        editor.reportFeedback(
          'error',
          'Dimensiones inválidas: el ancho y el alto deben ser números enteros positivos.'
        );
        return;
      }
      editor.commitResizeElement(selectedId, {
        x: view.x,
        y: view.y,
        width: parsedW.value,
        height: parsedH.value
      });
    });
  }

  return { syncGeometryFields, resetGeometrySignature };
}

function appendDefinitionItem(dlElement, termText, detailText) {
  const wrapper = document.createElement('div');
  wrapper.className = 'property-item';

  const dt = document.createElement('dt');
  dt.className = 'property-term';
  dt.textContent = termText;

  const dd = document.createElement('dd');
  dd.className = 'property-detail';
  dd.textContent = detailText;

  wrapper.appendChild(dt);
  wrapper.appendChild(dd);
  dlElement.appendChild(wrapper);
}

function createTextField({ id, label, value, placeholder = '' }) {
  const field = document.createElement('div');
  field.className = 'form-field';

  const lbl = document.createElement('label');
  lbl.htmlFor = id;
  lbl.className = 'control-label';
  lbl.textContent = label;

  const input = document.createElement('input');
  input.type = 'text';
  input.id = id;
  input.name = id;
  input.className = 'form-input';
  input.value = value ?? '';
  input.placeholder = placeholder;

  field.appendChild(lbl);
  field.appendChild(input);
  return { field, input };
}

function createTextareaField({ id, label, value, rows = 3 }) {
  const field = document.createElement('div');
  field.className = 'form-field';

  const lbl = document.createElement('label');
  lbl.htmlFor = id;
  lbl.className = 'control-label';
  lbl.textContent = label;

  const textarea = document.createElement('textarea');
  textarea.id = id;
  textarea.name = id;
  textarea.rows = rows;
  textarea.className = 'form-textarea';
  textarea.value = value ?? '';

  field.appendChild(lbl);
  field.appendChild(textarea);
  return { field, textarea };
}

function createCheckboxField({ id, label, checked }) {
  const lbl = document.createElement('label');
  lbl.htmlFor = id;
  lbl.className = 'checkbox-row';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.name = id;
  input.checked = Boolean(checked);

  const span = document.createElement('span');
  span.textContent = label;

  lbl.appendChild(input);
  lbl.appendChild(span);
  return { field: lbl, input };
}

function createSelectField({ id, label, options, selectedValue }) {
  const field = document.createElement('div');
  field.className = 'form-field';

  const lbl = document.createElement('label');
  lbl.htmlFor = id;
  lbl.className = 'control-label';
  lbl.textContent = label;

  const select = document.createElement('select');
  select.id = id;
  select.name = id;
  select.className = 'form-select';

  for (const optSpec of options) {
    const opt = document.createElement('option');
    opt.value = optSpec.value;
    opt.textContent = optSpec.label;
    select.appendChild(opt);
  }

  select.value = selectedValue ?? '';
  field.appendChild(lbl);
  field.appendChild(select);
  return { field, select };
}

function renderElementsPalette(listElement, descriptorsMap, editor) {
  listElement.replaceChildren();
  const activeTool = editor.getActiveTool();

  for (const descriptor of Object.values(descriptorsMap)) {
    const li = document.createElement('li');

    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive =
      activeTool.mode === 'insert-element' &&
      activeTool.elementType === descriptor.type;
    btn.className = isActive
      ? 'palette-button palette-button-active'
      : 'palette-button';
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    btn.title = `Seleccionar herramienta "${descriptor.label}" y hacer clic en el lienzo para insertar`;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'palette-button-label';
    const icon = createUmlIcon(descriptor.type, { doc: document, className: 'ui-icon ui-icon-sm' });
    if (icon) {
      labelSpan.appendChild(icon);
    }
    const textSpan = document.createElement('span');
    textSpan.textContent = descriptor.label;
    labelSpan.appendChild(textSpan);

    const tagSpan = document.createElement('span');
    tagSpan.className = 'palette-tag';
    tagSpan.textContent = descriptor.type;

    btn.appendChild(labelSpan);
    btn.appendChild(tagSpan);

    btn.addEventListener('click', () => {
      if (isActive) {
        editor.resetToolToSelect();
      } else {
        editor.setActiveTool({
          mode: 'insert-element',
          elementType: descriptor.type
        });
      }
    });

    li.appendChild(btn);
    listElement.appendChild(li);
  }
}

function renderRelationshipsPalette(listElement, descriptorsMap, editor) {
  listElement.replaceChildren();
  const activeTool = editor.getActiveTool();

  for (const descriptor of Object.values(descriptorsMap)) {
    const li = document.createElement('li');

    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive =
      activeTool.mode === 'create-relationship' &&
      activeTool.relationshipType === descriptor.type;
    btn.className = isActive
      ? 'palette-button palette-button-active'
      : 'palette-button';
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    btn.title = `Seleccionar relación "${descriptor.label}" y elegir origen y destino en el lienzo`;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'palette-button-label';
    const icon = createUmlIcon(descriptor.type, { doc: document, className: 'ui-icon ui-icon-sm' });
    if (icon) {
      labelSpan.appendChild(icon);
    }
    const textSpan = document.createElement('span');
    textSpan.textContent = descriptor.label;
    labelSpan.appendChild(textSpan);

    const tagSpan = document.createElement('span');
    tagSpan.className = 'palette-tag';
    tagSpan.textContent = descriptor.umlKeyword || descriptor.type;

    btn.appendChild(labelSpan);
    btn.appendChild(tagSpan);

    btn.addEventListener('click', () => {
      if (isActive) {
        editor.resetToolToSelect();
      } else {
        editor.setActiveTool({
          mode: 'create-relationship',
          relationshipType: descriptor.type
        });
      }
    });

    li.appendChild(btn);
    listElement.appendChild(li);
  }
}

function populateAccessibleEntitySelector(selectElement, diagramModel, selectedId) {
  selectElement.replaceChildren();

  const summaryOption = document.createElement('option');
  summaryOption.value = '';
  summaryOption.textContent = '— Resumen del documento activo —';
  selectElement.appendChild(summaryOption);

  const elementsGroup = document.createElement('optgroup');
  elementsGroup.label = 'Elementos UML (model.elements)';
  for (const { element } of diagramModel.getElementsInDrawOrder()) {
    const opt = document.createElement('option');
    opt.value = element.id;
    const displayLabel =
      element.name || (element.properties && element.properties.body) || element.id;
    opt.textContent = `[${element.type}] ${String(displayLabel).split('\n')[0]} (${element.id})`;
    elementsGroup.appendChild(opt);
  }
  selectElement.appendChild(elementsGroup);

  const relationshipsGroup = document.createElement('optgroup');
  relationshipsGroup.label = 'Relaciones UML (model.relationships)';
  for (const { relationship } of diagramModel.getRelationships()) {
    const opt = document.createElement('option');
    opt.value = relationship.id;
    opt.textContent = `[${relationship.type}] ${relationship.sourceId} → ${relationship.targetId} (${relationship.id})`;
    relationshipsGroup.appendChild(opt);
  }
  selectElement.appendChild(relationshipsGroup);

  selectElement.value = selectedId || '';
}

function buildElementPropertiesForm(container, element, editor) {
  container.replaceChildren();
  const props = element.properties || {};

  // 1. Campo Nombre o Cuerpo (Comment)
  if (element.type === 'Comment') {
    const { field } = createTextareaField({
      id: 'prop-comment-body',
      label: 'Texto de la nota (body):',
      value: props.body !== undefined ? props.body : element.name,
      rows: 3
    });
    container.appendChild(field);
  } else {
    const { field } = createTextField({
      id: 'prop-element-name',
      label:
        element.type === 'Actor' || element.type === 'UseCase'
          ? 'Nombre (obligatorio — must_have_name):'
          : 'Nombre del elemento:',
      value: element.name
    });
    container.appendChild(field);
  }

  // 2. Selector explícito de contención semántica (parentId — CAN-08)
  const validParents = editor.getAvailableParentContainersFor(element.id);
  const parentOptions = [
    { value: '', label: 'null (Raíz del diagrama — sin contenedor)' },
    ...validParents.map((p) => ({
      value: p.id,
      label: `[${p.type}] ${p.name || p.id} (${p.id})`
    }))
  ];
  const { field: parentField, select: parentSelect } = createSelectField({
    id: 'prop-element-parent',
    label: 'Contenedor semántico (parentId):',
    options: parentOptions,
    selectedValue: element.parentId || ''
  });
  if (validParents.length === 0 && !element.parentId) {
    parentSelect.disabled = true;
  }
  container.appendChild(parentField);

  // 3. Campos específicos según el tipo UML
  if (element.type === 'Actor') {
    const { field: variantField } = createSelectField({
      id: 'prop-actor-variant',
      label: 'Variante de notación (§18.1.4):',
      options: [
        { value: 'stickman', label: 'Stickman (Estándar)' },
        { value: 'rectangle', label: 'Rectángulo «actor»' }
      ],
      selectedValue: props.notationVariant === 'rectangle' ? 'rectangle' : 'stickman'
    });
    const { field: absField } = createCheckboxField({
      id: 'prop-is-abstract',
      label: 'Clasificador abstracto (nombre en cursiva)',
      checked: props.isAbstract
    });
    container.appendChild(variantField);
    container.appendChild(absField);
  } else if (element.type === 'UseCase') {
    const { field: absField } = createCheckboxField({
      id: 'prop-is-abstract',
      label: 'Caso de uso abstracto (nombre en cursiva)',
      checked: props.isAbstract
    });
    const { field: showEpField } = createCheckboxField({
      id: 'prop-show-ep',
      label: 'Mostrar compartimento de extension points',
      checked: props.showExtensionPoints !== false
    });
    const epLines = Array.isArray(props.extensionPoints)
      ? props.extensionPoints.map((ep) => `${ep.id}: ${ep.name}`).join('\n')
      : '';
    const { field: epTextareaField } = createTextareaField({
      id: 'prop-extension-points',
      label: 'Puntos de extensión (uno por línea, formato "id: Nombre"):',
      value: epLines,
      rows: 2
    });
    container.appendChild(absField);
    container.appendChild(showEpField);
    container.appendChild(epTextareaField);
  } else if (element.type === 'SystemBoundary') {
    const { field: stereoField } = createTextField({
      id: 'prop-stereotype',
      label: 'Estereotipo opcional (p. ej. «subsystem»):',
      value: props.stereotype || ''
    });
    container.appendChild(stereoField);
  } else if (
    element.type === 'Node' ||
    element.type === 'Device' ||
    element.type === 'ExecutionEnvironment'
  ) {
    const { field: instField } = createCheckboxField({
      id: 'prop-is-instance',
      label: 'Representar como instancia subrayada (DP-04)',
      checked: props.isInstance
    });
    const { field: clsField } = createTextField({
      id: 'prop-classifier-name',
      label: 'Clasificador base (classifierName — DP-04):',
      value: props.classifierName || '',
      placeholder: 'p. ej. AppServer'
    });
    const { field: stereoField } = createTextField({
      id: 'prop-stereotype',
      label: 'Estereotipo adicional:',
      value: props.stereotype || ''
    });
    container.appendChild(instField);
    container.appendChild(clsField);
    container.appendChild(stereoField);
  } else if (element.type === 'Artifact') {
    const { field: fileField } = createTextField({
      id: 'prop-file-name',
      label: 'Nombre físico de archivo (fileName):',
      value: props.fileName || ''
    });
    const { field: instField } = createCheckboxField({
      id: 'prop-is-instance',
      label: 'Representar como instancia subrayada (DP-04)',
      checked: props.isInstance
    });
    const { field: clsField } = createTextField({
      id: 'prop-classifier-name',
      label: 'Clasificador base (classifierName):',
      value: props.classifierName || ''
    });
    const manifestedLines = Array.isArray(props.manifestedElements)
      ? props.manifestedElements.map((m) => `${m.kind}: ${m.name}`).join('\n')
      : '';
    const { field: manifestedField } = createTextareaField({
      id: 'prop-manifested-elements',
      label: 'Elementos manifestados (uno por línea, "Tipo: Nombre", p. ej. "Component: OrderService"):',
      value: manifestedLines,
      rows: 2
    });
    container.appendChild(fileField);
    container.appendChild(instField);
    container.appendChild(clsField);
    container.appendChild(manifestedField);
  } else if (element.type === 'DeploymentSpecification') {
    const { field: depLocField } = createTextField({
      id: 'prop-deployment-location',
      label: 'Ubicación de despliegue (deploymentLocation):',
      value: props.deploymentLocation || ''
    });
    const { field: execLocField } = createTextField({
      id: 'prop-execution-location',
      label: 'Ubicación de ejecución (executionLocation):',
      value: props.executionLocation || ''
    });
    const specPropLines = Array.isArray(props.properties)
      ? props.properties.map((p) => `${p.name}: ${p.value}`).join('\n')
      : '';
    const { field: specPropsField } = createTextareaField({
      id: 'prop-spec-properties',
      label: 'Propiedades clave/valor (una por línea, formato "Nombre: Valor"):',
      value: specPropLines,
      rows: 3
    });
    container.appendChild(depLocField);
    container.appendChild(execLocField);
    container.appendChild(specPropsField);
  }

  // 4. Si el elemento tiene descendientes semánticos, ofrecer selector explícito de política de borrado
  const descendants = editor.getDiagramModel().getDescendantIds(element.id);
  if (descendants.length > 0) {
    const { field: policyField } = createSelectField({
      id: 'prop-delete-policy',
      label: `Política al eliminar contenedor (${descendants.length} descendiente(s)):`,
      options: [
        {
          value: 'detach',
          label: 'Desacoplar hijos a la raíz (conservar figuras internas)'
        },
        {
          value: 'cascade',
          label: 'Eliminar en cascada contenedor y todos sus descendientes'
        }
      ],
      selectedValue: 'detach'
    });
    container.appendChild(policyField);
  }
}

function readElementChangesFromForm(element) {
  const getVal = (id) => {
    const el = document.getElementById(id);
    return el ? el.value : undefined;
  };
  const getChecked = (id) => {
    const el = document.getElementById(id);
    return el ? Boolean(el.checked) : false;
  };

  const parentRaw = getVal('prop-element-parent');
  const parentId = parentRaw === '' || parentRaw === undefined ? null : parentRaw;
  const updatedProps = { ...(element.properties || {}) };
  let updatedName = element.name;

  if (element.type === 'Comment') {
    updatedProps.body = getVal('prop-comment-body') ?? '';
  } else {
    updatedName = getVal('prop-element-name') ?? '';
  }

  if (element.type === 'Actor') {
    updatedProps.notationVariant =
      getVal('prop-actor-variant') === 'rectangle' ? 'rectangle' : 'stickman';
    updatedProps.isAbstract = getChecked('prop-is-abstract');
  } else if (element.type === 'UseCase') {
    updatedProps.isAbstract = getChecked('prop-is-abstract');
    updatedProps.showExtensionPoints = getChecked('prop-show-ep');

    const rawLines = String(getVal('prop-extension-points') || '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    updatedProps.extensionPoints = rawLines.map((line, idx) => {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        return {
          id: line.slice(0, colonIdx).trim(),
          name: line.slice(colonIdx + 1).trim()
        };
      }
      return {
        id: `ep-${idx + 1}`,
        name: line
      };
    });
  } else if (element.type === 'SystemBoundary') {
    updatedProps.stereotype = (getVal('prop-stereotype') || '').trim();
  } else if (
    element.type === 'Node' ||
    element.type === 'Device' ||
    element.type === 'ExecutionEnvironment'
  ) {
    updatedProps.isInstance = getChecked('prop-is-instance');
    updatedProps.classifierName = (getVal('prop-classifier-name') || '').trim();
    updatedProps.stereotype = (getVal('prop-stereotype') || '').trim();
  } else if (element.type === 'Artifact') {
    updatedProps.fileName = (getVal('prop-file-name') || '').trim();
    updatedProps.isInstance = getChecked('prop-is-instance');
    updatedProps.classifierName = (getVal('prop-classifier-name') || '').trim();
    const rawManifested = getVal('prop-manifested-elements') || '';
    updatedProps.manifestedElements = rawManifested
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) {
          return { kind: 'Component', name: line };
        }
        return {
          kind: line.slice(0, colonIdx).trim(),
          name: line.slice(colonIdx + 1).trim()
        };
      });
  } else if (element.type === 'DeploymentSpecification') {
    updatedProps.deploymentLocation = (getVal('prop-deployment-location') || '').trim();
    updatedProps.executionLocation = (getVal('prop-execution-location') || '').trim();
    const rawSpecProps = getVal('prop-spec-properties') || '';
    updatedProps.properties = rawSpecProps
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) {
          return { name: line, value: '' };
        }
        return {
          name: line.slice(0, colonIdx).trim(),
          value: line.slice(colonIdx + 1).trim()
        };
      });
  }

  return {
    name: updatedName,
    parentId,
    properties: updatedProps
  };
}

function renderInspectorDetails(dlElement, editor) {
  dlElement.replaceChildren();
  const diagramModel = editor.getDiagramModel();
  const metadata = diagramModel.getMetadata();
  const counts = diagramModel.getCounts();
  const inspectedId = editor.getInspectedEntityId();

  if (!inspectedId) {
    appendDefinitionItem(dlElement, 'ID Documento', metadata.id);
    appendDefinitionItem(dlElement, 'Nombre', metadata.name);
    appendDefinitionItem(dlElement, 'diagramType', metadata.diagramType);
    appendDefinitionItem(dlElement, 'schemaVersion', String(metadata.schemaVersion));
    appendDefinitionItem(dlElement, 'Total elementos', String(counts.elementsCount));
    appendDefinitionItem(dlElement, 'Total relaciones', String(counts.relationshipsCount));
    return;
  }

  const element = diagramModel.getElementById(inspectedId);
  if (element) {
    const viewBox = editor.getEffectiveElementView(inspectedId);
    const descendants = diagramModel.getDescendantIds(inspectedId);
    appendDefinitionItem(dlElement, 'Categoría', 'Elemento UML (model.elements)');
    appendDefinitionItem(dlElement, 'id', element.id);
    appendDefinitionItem(dlElement, 'type', element.type);
    appendDefinitionItem(dlElement, 'name', element.name || '(sin nombre)');
    appendDefinitionItem(dlElement, 'parentId (contención)', element.parentId || 'null (raíz)');
    appendDefinitionItem(
      dlElement,
      'Descendientes semánticos',
      descendants.length > 0 ? descendants.join(', ') : 'Ninguno'
    );
    if (viewBox) {
      appendDefinitionItem(
        dlElement,
        'Geometría (view.elements)',
        `x=${viewBox.x}, y=${viewBox.y}, w=${viewBox.width}, h=${viewBox.height}`
      );
    }
    appendDefinitionItem(
      dlElement,
      'properties',
      JSON.stringify(element.properties || {})
    );
    return;
  }

  const relationship = diagramModel.getRelationshipById(inspectedId);
  if (relationship) {
    appendDefinitionItem(dlElement, 'Categoría', 'Relación UML (model.relationships)');
    appendDefinitionItem(dlElement, 'id', relationship.id);
    appendDefinitionItem(dlElement, 'type', relationship.type);
    appendDefinitionItem(dlElement, 'sourceId', relationship.sourceId);
    appendDefinitionItem(dlElement, 'targetId', relationship.targetId);
    appendDefinitionItem(
      dlElement,
      'properties',
      JSON.stringify(relationship.properties || {})
    );
  }
}

function initApp() {
  const modeSelect = document.getElementById('diagram-mode-select');
  const btnNew = document.getElementById('btn-new');
  const btnRestoreDemo = document.getElementById('btn-restore-demo');
  const btnToolSelect = document.getElementById('btn-tool-select');
  const paletteElementsList = document.getElementById('palette-elements-list');
  const paletteRelationshipsList = document.getElementById('palette-relationships-list');
  const canvasTitle = document.getElementById('canvas-document-title');
  const canvasSubtitle = document.getElementById('canvas-document-subtitle');
  const accessibleEntitySelect = document.getElementById('accessible-entity-select');
  const propertiesErrorAlert = document.getElementById('properties-error-alert');
  const elementEditorSection = document.getElementById('element-editor-section');
  const elementPropertiesForm = document.getElementById('element-properties-form');
  const elementDynamicFields = document.getElementById('element-dynamic-fields');
  const btnDeleteEntity = document.getElementById('btn-delete-entity');
  const relationshipActionsSection = document.getElementById('relationship-actions-section');
  const btnDeleteRelationship = document.getElementById('btn-delete-relationship');
  const extendConfirmSection = document.getElementById('extend-confirm-section');
  const extendConfirmSummary = document.getElementById('extend-confirm-summary');
  const extendConfirmForm = document.getElementById('extend-confirm-form');
  const extendConfirmEpSelect = document.getElementById('extend-confirm-ep-select');
  const extendConfirmNewEpName = document.getElementById('extend-confirm-new-ep-name');
  const extendConfirmCondition = document.getElementById('extend-confirm-condition');
  const btnCancelExtend = document.getElementById('btn-cancel-extend');
  const relationshipCreatorForm = document.getElementById('relationship-creator-form');
  const relCreateTypeSelect = document.getElementById('rel-create-type');
  const relCreateSourceSelect = document.getElementById('rel-create-source');
  const relCreateTargetSelect = document.getElementById('rel-create-target');
  const relCreateExtendWrapper = document.getElementById('rel-create-extend-wrapper');
  const relCreateExtensionPointSelect = document.getElementById('rel-create-extension-point');
  const relCreateNewEpName = document.getElementById('rel-create-new-ep-name');
  const relCreateExtendCondition = document.getElementById('rel-create-extend-condition');
  const relCreateExtendHint = document.getElementById('rel-create-extend-hint');
  const modelWarningsSection = document.getElementById('model-warnings-section');
  const modelWarningsList = document.getElementById('model-warnings-list');
  const inspectorDetailsList = document.getElementById('inspector-details-list');
  const statusMessage = document.getElementById('status-message');
  const statusDiagramType = document.getElementById('status-diagram-type');
  const statusActiveTool = document.getElementById('status-active-tool');
  const statusModelCounts = document.getElementById('status-model-counts');
  const statusContextHint = document.getElementById('status-context-hint');
  const selectedEntityHeader = document.getElementById('selected-entity-header');
  const documentSummaryEmpty = document.getElementById('document-summary-empty');
  const documentSummaryList = document.getElementById('document-summary-list');
  const structureOutlineList = document.getElementById('structure-outline-list');
  const validationTabBadge = document.getElementById('validation-tab-badge');
  const validationOkState = document.getElementById('validation-ok-state');
  const canvasElement = document.getElementById('uml-canvas');

  const editor = new Editor();
  const renderer = new CanvasRenderer(canvasElement, editor);
  const interactionManager = new InteractionManager({
    canvas: canvasElement,
    editor,
    renderer
  });

  const chrome = bindWorkspaceChrome({
    doc: document,
    onResizeCanvas: () => {
      if (typeof renderer.resize === 'function') {
        renderer.resize();
      }
      renderer.requestRender();
    }
  });
  let lastToastKey = '';

  const geometryController = bindElementGeometryControls({ doc: document, editor });

  let lastFormSignature = '';

  function syncStatusBar() {
    const feedback = editor.getStatusFeedback();
    statusMessage.textContent = feedback.message;
    statusMessage.dataset.level = feedback.level;
    statusMessage.className =
      feedback.level === 'error'
        ? 'status-pill status-pill-error'
        : feedback.level === 'info'
          ? 'status-pill status-pill-info'
          : 'status-pill';

    const nextToastKey = `${feedback.level}:${feedback.message}`;
    if (feedback.message && nextToastKey !== lastToastKey) {
      if (lastToastKey !== '') {
        chrome.showToast(feedback.level, feedback.message);
      }
      lastToastKey = nextToastKey;
    }

    if (feedback.level === 'error') {
      propertiesErrorAlert.textContent = feedback.message;
      propertiesErrorAlert.hidden = false;
    } else {
      propertiesErrorAlert.textContent = '';
      propertiesErrorAlert.hidden = true;
    }

    const activeTool = editor.getActiveTool();
    if (activeTool.mode === 'insert-element') {
      statusActiveTool.textContent = `Insertar ${activeTool.elementType}`;
      if (statusContextHint) {
        statusContextHint.textContent = 'Clic en el lienzo para insertar · Esc para cancelar';
      }
    } else if (activeTool.mode === 'create-relationship') {
      statusActiveTool.textContent = `Conectar ${activeTool.relationshipType}`;
      if (statusContextHint) {
        statusContextHint.textContent = 'Selecciona origen y destino · Esc para cancelar';
      }
    } else {
      statusActiveTool.textContent = 'Seleccionar';
      if (statusContextHint) {
        statusContextHint.textContent = 'Esc para cancelar · Supr para eliminar';
      }
    }

    const isSelectActive = activeTool.mode === 'select';
    btnToolSelect.className = isSelectActive
      ? 'palette-button palette-button-active'
      : 'palette-button';
    btnToolSelect.setAttribute('aria-pressed', isSelectActive ? 'true' : 'false');
  }

  function syncExtendExtensionPointField() {
    const selectedRelType = relCreateTypeSelect.value;
    const selectedTargetId = relCreateTargetSelect.value;
    if (selectedRelType !== 'Extend') {
      relCreateExtendWrapper.hidden = true;
      relCreateExtendHint.hidden = true;
      relCreateExtensionPointSelect.replaceChildren();
      return;
    }

    relCreateExtendWrapper.hidden = false;
    const extensionPoints = selectedTargetId
      ? editor.getAvailableExtensionPointsFor(selectedTargetId)
      : [];
    const prevValue = relCreateExtensionPointSelect.value;
    relCreateExtensionPointSelect.replaceChildren();

    if (extensionPoints.length === 0) {
      const emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = '— Sin ExtensionPoints disponibles —';
      relCreateExtensionPointSelect.appendChild(emptyOpt);
      relCreateExtendHint.textContent =
        'DP-03: El caso de uso destino no tiene ExtensionPoints. Agregue uno en sus propiedades antes de confirmar Extend.';
      relCreateExtendHint.hidden = false;
    } else {
      relCreateExtendHint.hidden = true;
      for (const ep of extensionPoints) {
        const opt = document.createElement('option');
        opt.value = ep.id;
        opt.textContent = `${ep.name} (${ep.id})`;
        relCreateExtensionPointSelect.appendChild(opt);
      }
      if (extensionPoints.some((ep) => ep.id === prevValue)) {
        relCreateExtensionPointSelect.value = prevValue;
      }
    }
  }

  function syncRelationshipCreatorControls() {
    const diagramModel = editor.getDiagramModel();
    const catalog = editor.getActiveCatalog();
    const prevType = relCreateTypeSelect.value;
    const prevSource = relCreateSourceSelect.value;
    const prevTarget = relCreateTargetSelect.value;

    relCreateTypeSelect.replaceChildren();
    for (const descriptor of Object.values(catalog.relationships)) {
      const opt = document.createElement('option');
      opt.value = descriptor.type;
      opt.textContent = `${descriptor.label} (${descriptor.type})`;
      relCreateTypeSelect.appendChild(opt);
    }
    if (
      prevType &&
      Object.prototype.hasOwnProperty.call(catalog.relationships, prevType)
    ) {
      relCreateTypeSelect.value = prevType;
    }

    const elements = diagramModel.getElementsInDrawOrder().map((entry) => entry.element);
    const relationships = diagramModel
      .getRelationships()
      .map((entry) => entry.relationship)
      .filter((rel) => rel.type !== 'CommentLink');

    relCreateSourceSelect.replaceChildren();
    relCreateTargetSelect.replaceChildren();

    if (elements.length === 0) {
      const emptySrc = document.createElement('option');
      emptySrc.value = '';
      emptySrc.textContent = '— Sin elementos disponibles —';
      relCreateSourceSelect.appendChild(emptySrc);

      const emptyTgt = document.createElement('option');
      emptyTgt.value = '';
      emptyTgt.textContent = '— Sin destinos disponibles —';
      relCreateTargetSelect.appendChild(emptyTgt);
    } else {
      for (const el of elements) {
        const label = `[${el.type}] ${el.name || el.properties?.body || el.id} (${el.id})`;
        const srcOpt = document.createElement('option');
        srcOpt.value = el.id;
        srcOpt.textContent = label;
        relCreateSourceSelect.appendChild(srcOpt);

        const tgtOpt = document.createElement('option');
        tgtOpt.value = el.id;
        tgtOpt.textContent = label;
        relCreateTargetSelect.appendChild(tgtOpt);
      }

      if (relCreateTypeSelect.value === 'CommentLink' && relationships.length > 0) {
        const relGroup = document.createElement('optgroup');
        relGroup.label = 'Relaciones UML semánticas (CMN-REL-01)';
        for (const rel of relationships) {
          const opt = document.createElement('option');
          opt.value = rel.id;
          opt.textContent = `[${rel.type}] ${rel.sourceId} → ${rel.targetId} (${rel.id})`;
          relGroup.appendChild(opt);
        }
        relCreateTargetSelect.appendChild(relGroup);
      }
    }

    if (prevSource && elements.some((el) => el.id === prevSource)) {
      relCreateSourceSelect.value = prevSource;
    }
    if (
      prevTarget &&
      (elements.some((el) => el.id === prevTarget) ||
        (relCreateTypeSelect.value === 'CommentLink' &&
          relationships.some((rel) => rel.id === prevTarget)))
    ) {
      relCreateTargetSelect.value = prevTarget;
    }

    syncExtendExtensionPointField();
  }

  function syncExtendConfirmationPanel() {
    const pending = editor.getPendingExtendConfirmation();
    if (!pending) {
      extendConfirmSection.hidden = true;
      extendConfirmEpSelect.replaceChildren();
      extendConfirmSummary.textContent = '';
      if (extendConfirmNewEpName) {
        extendConfirmNewEpName.value = '';
      }
      if (extendConfirmCondition) {
        extendConfirmCondition.value = '';
      }
      return;
    }

    const diagramModel = editor.getDiagramModel();
    const sourceEl = diagramModel.getElementById(pending.sourceId);
    const targetEl = diagramModel.getElementById(pending.targetId);

    extendConfirmSummary.textContent = `Extensor: ${sourceEl ? sourceEl.name : pending.sourceId} → Base: ${targetEl ? targetEl.name : pending.targetId}`;
    extendConfirmEpSelect.replaceChildren();
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent =
      pending.extensionPoints.length > 0
        ? '— Seleccione existente o cree uno nuevo abajo —'
        : '— Sin puntos existentes (cree uno nuevo abajo) —';
    extendConfirmEpSelect.appendChild(emptyOpt);

    for (const ep of pending.extensionPoints) {
      const opt = document.createElement('option');
      opt.value = ep.id;
      opt.textContent = `${ep.name} (${ep.id})`;
      extendConfirmEpSelect.appendChild(opt);
    }
    if (pending.extensionPoints.length > 0) {
      extendConfirmEpSelect.value = pending.extensionPoints[0].id;
    }
    extendConfirmSection.hidden = false;
  }

  function syncModelWarningsPanel() {
    const warnings = editor.getModelWarnings();
    modelWarningsList.replaceChildren();
    if (validationTabBadge) {
      validationTabBadge.textContent = String(warnings ? warnings.length : 0);
      validationTabBadge.hidden = !warnings || warnings.length === 0;
    }
    if (!warnings || warnings.length === 0) {
      modelWarningsSection.hidden = true;
      if (validationOkState) {
        validationOkState.hidden = false;
      }
      return;
    }
    if (validationOkState) {
      validationOkState.hidden = true;
    }
    for (const warn of warnings) {
      const li = document.createElement('li');
      li.textContent = warn.message;
      modelWarningsList.appendChild(li);
    }
    modelWarningsSection.hidden = false;
  }

  function renderStructureOutline(diagramModel, selectedId) {
    if (!structureOutlineList) {
      return;
    }
    structureOutlineList.replaceChildren();
    const elements = diagramModel.getElementsInDrawOrder().map((entry) => entry.element);
    const relationships = diagramModel.getRelationships().map((entry) => entry.relationship);

    for (const el of elements) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = [
        'outline-item-btn',
        el.id === selectedId ? 'outline-item-selected' : '',
        el.parentId ? 'outline-item-child' : ''
      ]
        .filter(Boolean)
        .join(' ');
      const icon = createUmlIcon(el.type, { doc: document, className: 'ui-icon ui-icon-sm' });
      if (icon) {
        btn.appendChild(icon);
      }
      const txt = document.createElement('span');
      txt.textContent = `[${el.type}] ${el.name || el.id}`;
      btn.appendChild(txt);
      btn.addEventListener('click', () => editor.setSelectedEntity(el.id));
      li.appendChild(btn);
      structureOutlineList.appendChild(li);
    }

    for (const rel of relationships) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `outline-item-btn${rel.id === selectedId ? ' outline-item-selected' : ''}`;
      const icon = createUmlIcon(rel.type, { doc: document, className: 'ui-icon ui-icon-sm' });
      if (icon) {
        btn.appendChild(icon);
      }
      const txt = document.createElement('span');
      txt.textContent = `${rel.type}: ${rel.sourceId} → ${rel.targetId}`;
      btn.appendChild(txt);
      btn.addEventListener('click', () => editor.setSelectedEntity(rel.id));
      li.appendChild(btn);
      structureOutlineList.appendChild(li);
    }
  }

  function renderSelectedEntityHeader(selectedElement, selectedRelationship) {
    if (!selectedEntityHeader) {
      return;
    }
    selectedEntityHeader.replaceChildren();
    const target = selectedElement || selectedRelationship;
    if (!target) {
      selectedEntityHeader.hidden = true;
      return;
    }
    const icon = createUmlIcon(target.type, { doc: document, className: 'ui-icon' });
    if (icon) {
      selectedEntityHeader.appendChild(icon);
    }
    const metaWrap = document.createElement('div');
    metaWrap.className = 'selected-entity-meta';
    const typeSpan = document.createElement('span');
    typeSpan.className = 'selected-entity-type';
    typeSpan.textContent = target.type;
    const nameSpan = document.createElement('span');
    nameSpan.className = 'selected-entity-name';
    nameSpan.textContent = selectedElement
      ? selectedElement.name || selectedElement.id
      : `${selectedRelationship.sourceId} → ${selectedRelationship.targetId}`;
    metaWrap.appendChild(typeSpan);
    metaWrap.appendChild(nameSpan);
    selectedEntityHeader.appendChild(metaWrap);
    selectedEntityHeader.hidden = false;
  }

  function renderEmptyDocumentSummary(metadata, counts) {
    if (!documentSummaryEmpty || !documentSummaryList) {
      return;
    }
    documentSummaryList.replaceChildren();
    appendDefinitionItem(documentSummaryList, 'Nombre', metadata.name);
    appendDefinitionItem(
      documentSummaryList,
      'Tipo UML',
      metadata.diagramType === 'deployment' ? 'Despliegue' : 'Casos de Uso'
    );
    appendDefinitionItem(documentSummaryList, 'Elementos', String(counts.elementsCount));
    appendDefinitionItem(documentSummaryList, 'Relaciones', String(counts.relationshipsCount));
    appendDefinitionItem(documentSummaryList, 'Estado', editor.getStatusFeedback().message);
  }

  function syncUserInterface() {
    const diagramModel = editor.getDiagramModel();
    const catalog = editor.getActiveCatalog();
    const metadata = diagramModel.getMetadata();
    const counts = diagramModel.getCounts();
    const selectedId = editor.getSelectedEntityId();

    modeSelect.value = metadata.diagramType;
    canvasTitle.textContent = metadata.name;
    canvasSubtitle.textContent = ` · [${catalog.displayName}]`;
    if (statusDiagramType) {
      statusDiagramType.textContent = catalog.displayName;
    }
    if (statusModelCounts) {
      statusModelCounts.textContent = `${counts.elementsCount} elementos · ${counts.relationshipsCount} relaciones`;
    }

    renderElementsPalette(paletteElementsList, catalog.elements, editor);
    renderRelationshipsPalette(paletteRelationshipsList, catalog.relationships, editor);

    populateAccessibleEntitySelector(accessibleEntitySelect, diagramModel, selectedId);
    renderStructureOutline(diagramModel, selectedId);
    syncRelationshipCreatorControls();
    syncExtendConfirmationPanel();
    syncModelWarningsPanel();
    renderInspectorDetails(inspectorDetailsList, editor);
    syncStatusBar();

    const btnUndo = document.getElementById('btn-undo');
    const btnRedo = document.getElementById('btn-redo');
    const menuBtnUndo = document.getElementById('menu-btn-undo');
    const menuBtnRedo = document.getElementById('menu-btn-redo');
    const menuBtnDelete = document.getElementById('menu-btn-delete');
    const zoomIndicator = document.getElementById('zoom-level-indicator');
    const statusZoom = document.getElementById('status-zoom');
    if (btnUndo) {
      btnUndo.disabled = !editor.canUndo();
    }
    if (btnRedo) {
      btnRedo.disabled = !editor.canRedo();
    }
    if (menuBtnUndo) {
      menuBtnUndo.disabled = !editor.canUndo();
    }
    if (menuBtnRedo) {
      menuBtnRedo.disabled = !editor.canRedo();
    }
    if (menuBtnDelete) {
      menuBtnDelete.disabled = !selectedId;
    }
    if (zoomIndicator || statusZoom) {
      const { zoom } = editor.getViewport().getState();
      const zoomText = `${Math.round(zoom * 100)}%`;
      if (zoomIndicator) {
        zoomIndicator.textContent = zoomText;
      }
      if (statusZoom) {
        statusZoom.textContent = zoomText;
      }
    }

    const selectedElement = selectedId ? diagramModel.getElementById(selectedId) : null;
    const selectedRelationship = selectedId
      ? diagramModel.getRelationshipById(selectedId)
      : null;

    renderSelectedEntityHeader(selectedElement, selectedRelationship);
    if (documentSummaryEmpty) {
      documentSummaryEmpty.hidden = Boolean(selectedElement || selectedRelationship);
      if (!selectedElement && !selectedRelationship) {
        renderEmptyDocumentSummary(metadata, counts);
      }
    }

    if (selectedElement) {
      elementEditorSection.hidden = false;
      relationshipActionsSection.hidden = true;

      // Evitar reconstruir los inputs mientras se arrastra en vivo el mismo elemento
      const currentSignature = JSON.stringify({
        id: selectedElement.id,
        name: selectedElement.name,
        parentId: selectedElement.parentId,
        properties: selectedElement.properties,
        elementsCount: counts.elementsCount
      });
      if (currentSignature !== lastFormSignature) {
        buildElementPropertiesForm(elementDynamicFields, selectedElement, editor);
        lastFormSignature = currentSignature;
      }
      geometryController.syncGeometryFields(selectedElement);
    } else if (selectedRelationship) {
      elementEditorSection.hidden = true;
      relationshipActionsSection.hidden = false;
      lastFormSignature = '';
      geometryController.resetGeometrySignature();
    } else {
      elementEditorSection.hidden = true;
      relationshipActionsSection.hidden = true;
      lastFormSignature = '';
      geometryController.resetGeometrySignature();
    }

    renderer.requestRender();
  }

  const requestedDiagramId =
    typeof window !== 'undefined' ? readDiagramIdFromUrl(window.location.href) : null;
  let urlSyncEnabled = false;

  const apiClient = createApiClient();
  const confirmDialog = createConfirmDialogController({ doc: document });
  let syncCloudUi = () => {};
  const cloudController = createCloudSessionController({
    editor,
    apiClient,
    onStateChange: () => {
      syncCloudUi();
      if (urlSyncEnabled) {
        const active = cloudController.getState().activeCloudDiagram;
        syncDiagramIdInUrl(active ? active.id : null);
      }
    }
  });

  function confirmDiscardUnsaved(actionLabel) {
    const state = cloudController.getState();
    if (!state.isDirty) {
      return true;
    }
    return confirmDialog.requestConfirmation({
      title: 'Cambios sin guardar',
      message: `Hay cambios sin guardar en el diagrama actual. ¿Deseas continuar con "${actionLabel}" y descartarlos?`,
      confirmLabel: 'Descartar cambios',
      cancelLabel: 'Seguir editando',
      tone: 'danger'
    });
  }

  function confirmDeleteDiagram(title) {
    return confirmDialog.requestConfirmation({
      title: 'Eliminar diagrama',
      message: `¿Eliminar permanentemente el diagrama "${title}"? Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      cancelLabel: 'Cancelar',
      tone: 'danger'
    });
  }

  modeSelect.addEventListener('change', async (event) => {
    const nextMode = event.target.value;
    if (!(await confirmDiscardUnsaved('cambiar de modo'))) {
      modeSelect.value = editor.getDiagramType();
      return;
    }
    editor.loadSampleDiagram(nextMode);
    cloudController.detachCloudDocument();
  });

  btnNew.addEventListener('click', async () => {
    if (!(await confirmDiscardUnsaved('crear diagrama vacío'))) {
      return;
    }
    editor.createNewEmptyDiagram(editor.getDiagramType());
    cloudController.detachCloudDocument();
  });

  btnRestoreDemo.addEventListener('click', async () => {
    if (!(await confirmDiscardUnsaved('cargar ejemplo'))) {
      return;
    }
    editor.loadSampleDiagram(editor.getDiagramType());
    cloudController.detachCloudDocument();
  });

  bindToolbarControls({
    doc: document,
    editor,
    canvasElement,
    onBeforeOpenLocalJson: () => confirmDiscardUnsaved('abrir archivo JSON local'),
    onAfterOpenLocalJson: () => cloudController.detachCloudDocument()
  });

  // Delegación de acciones de menú Editar/Ver hacia controles existentes sin duplicar lógica
  const menuDelegates = [
    ['menu-btn-undo', () => editor.undo()],
    ['menu-btn-redo', () => editor.redo()],
    ['menu-btn-delete', () => editor.deleteSelectedEntity()],
    ['menu-btn-zoom-in', () => document.getElementById('btn-zoom-in')?.click()],
    ['menu-btn-zoom-out', () => document.getElementById('btn-zoom-out')?.click()],
    ['menu-btn-zoom-reset', () => document.getElementById('btn-zoom-reset')?.click()],
    ['menu-btn-zoom-fit', () => document.getElementById('btn-zoom-fit')?.click()],
    [
      'menu-btn-toggle-palette',
      () => {
        const ws = document.querySelector('.app-workspace');
        chrome.setPaletteCollapsed(!ws?.classList.contains('workspace-palette-collapsed'));
      }
    ],
    [
      'menu-btn-toggle-inspector',
      () => {
        const ws = document.querySelector('.app-workspace');
        chrome.setInspectorCollapsed(!ws?.classList.contains('workspace-inspector-collapsed'));
      }
    ]
  ];
  for (const [id, handler] of menuDelegates) {
    document.getElementById(id)?.addEventListener('click', handler);
  }

  const cloudUiBinding = bindCloudControls({
    doc: document,
    editor,
    cloudController,
    confirmDiscard: confirmDiscardUnsaved,
    confirmDelete: confirmDeleteDiagram
  });
  syncCloudUi = cloudUiBinding.syncCloudUi;
  syncCloudUi();

  restoreInitialSessionAndDiagram({
    cloudController,
    requestedDiagramId,
    editor,
    onSyncUrl: (id) => syncDiagramIdInUrl(id)
  }).finally(() => {
    urlSyncEnabled = true;
    const active = cloudController.getState().activeCloudDiagram;
    syncDiagramIdInUrl(active ? active.id : null);
  });

  btnToolSelect.addEventListener('click', () => {
    editor.resetToolToSelect();
  });

  accessibleEntitySelect.addEventListener('change', (event) => {
    editor.setSelectedEntity(event.target.value || null);
  });

  elementPropertiesForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const selectedId = editor.getSelectedEntityId();
    if (!selectedId) {
      return;
    }
    const element = editor.getDiagramModel().getElementById(selectedId);
    if (!element) {
      return;
    }
    const changes = readElementChangesFromForm(element);
    editor.updateElementProperties(selectedId, changes);
  });

  btnDeleteEntity.addEventListener('click', () => {
    const policySelect = document.getElementById('prop-delete-policy');
    const descendantPolicy =
      policySelect && policySelect.value === 'cascade' ? 'cascade' : 'detach';
    editor.deleteSelectedEntity({ descendantPolicy });
  });

  btnDeleteRelationship.addEventListener('click', () => {
    editor.deleteSelectedEntity();
  });

  relCreateTypeSelect.addEventListener('change', () => {
    syncRelationshipCreatorControls();
  });

  relCreateTargetSelect.addEventListener('change', () => {
    syncExtendExtensionPointField();
  });

  relationshipCreatorForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const type = relCreateTypeSelect.value;
    const sourceId = relCreateSourceSelect.value;
    const targetId = relCreateTargetSelect.value;

    if (type === 'Extend') {
      const res = editor.createExtendRelationship({
        sourceId,
        targetId,
        extensionPointId: relCreateExtensionPointSelect.value,
        newExtensionPointName: relCreateNewEpName ? relCreateNewEpName.value : '',
        condition: relCreateExtendCondition ? relCreateExtendCondition.value : ''
      });
      if (res.isValid) {
        if (relCreateNewEpName) relCreateNewEpName.value = '';
        if (relCreateExtendCondition) relCreateExtendCondition.value = '';
      }
      return;
    }

    editor.createRelationship({
      type,
      sourceId,
      targetId,
      properties: {}
    });
  });

  extendConfirmForm.addEventListener('submit', (event) => {
    event.preventDefault();
    editor.confirmPendingExtend({
      extensionPointId: extendConfirmEpSelect.value,
      newExtensionPointName: extendConfirmNewEpName ? extendConfirmNewEpName.value : '',
      condition: extendConfirmCondition ? extendConfirmCondition.value : ''
    });
  });

  btnCancelExtend.addEventListener('click', () => {
    editor.cancelPendingExtend();
  });

  window.addEventListener('resize', () => {
    renderer.requestRender();
  });

  editor.subscribe(syncUserInterface);
  syncUserInterface();

  // Exponer referencia de solo depuración si fuera necesaria en consola de pruebas
  window.__umlEditorApp = { editor, renderer, interactionManager };
}

/**
 * Conecta los controles de barra superior (historial, zoom/pan, E/S JSON y PNG)
 * reutilizando la referencia explícita `canvasElement` sin variables globales implícitas.
 *
 * @param {{
 *   doc?: Document,
 *   editor: Editor,
 *   canvasElement: HTMLElement,
 *   triggerDownload?: (blob: Blob, filename: string) => void
 * }} options
 */
export function bindToolbarControls({
  doc = document,
  editor,
  canvasElement,
  triggerDownload = null,
  onBeforeOpenLocalJson = () => true,
  onAfterOpenLocalJson = () => {}
}) {
  const btnUndo = doc.getElementById('btn-undo');
  const btnRedo = doc.getElementById('btn-redo');
  const btnSaveJson = doc.getElementById('btn-save-json');
  const btnOpenJson = doc.getElementById('btn-open-json');
  const jsonFileInput = doc.getElementById('json-file-input');
  const btnExportPng = doc.getElementById('btn-export-png');
  const btnPanLeft = doc.getElementById('btn-pan-left');
  const btnPanUp = doc.getElementById('btn-pan-up');
  const btnPanDown = doc.getElementById('btn-pan-down');
  const btnPanRight = doc.getElementById('btn-pan-right');
  const btnZoomIn = doc.getElementById('btn-zoom-in');
  const btnZoomOut = doc.getElementById('btn-zoom-out');
  const btnZoomReset = doc.getElementById('btn-zoom-reset');
  const btnZoomFit = doc.getElementById('btn-zoom-fit');

  function getCanvasCenterScreenPoint() {
    const rect = canvasElement.getBoundingClientRect();
    return {
      x: (rect.width || 960) / 2,
      y: (rect.height || 580) / 2
    };
  }

  function defaultTriggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = filename;
    doc.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const downloadBlob =
    typeof triggerDownload === 'function' ? triggerDownload : defaultTriggerDownload;

  if (btnUndo) {
    btnUndo.addEventListener('click', () => editor.undo());
  }
  if (btnRedo) {
    btnRedo.addEventListener('click', () => editor.redo());
  }
  if (btnPanLeft) {
    btnPanLeft.addEventListener('click', () => editor.panBy(ACCESSIBLE_PAN_STEP_PX, 0));
  }
  if (btnPanRight) {
    btnPanRight.addEventListener('click', () => editor.panBy(-ACCESSIBLE_PAN_STEP_PX, 0));
  }
  if (btnPanUp) {
    btnPanUp.addEventListener('click', () => editor.panBy(0, ACCESSIBLE_PAN_STEP_PX));
  }
  if (btnPanDown) {
    btnPanDown.addEventListener('click', () => editor.panBy(0, -ACCESSIBLE_PAN_STEP_PX));
  }
  if (btnZoomIn) {
    btnZoomIn.addEventListener('click', () => editor.zoomIn(getCanvasCenterScreenPoint()));
  }
  if (btnZoomOut) {
    btnZoomOut.addEventListener('click', () => editor.zoomOut(getCanvasCenterScreenPoint()));
  }
  if (btnZoomReset) {
    btnZoomReset.addEventListener('click', () => editor.resetViewport());
  }
  if (btnZoomFit) {
    btnZoomFit.addEventListener('click', () => {
      const rect = canvasElement.getBoundingClientRect();
      editor.fitViewportToDiagram({
        width: rect.width || 960,
        height: rect.height || 580
      });
    });
  }

  if (btnSaveJson) {
    btnSaveJson.addEventListener('click', () => {
      const prepared = prepareJsonExport(editor.getDiagramModel());
      if (!prepared.isValid) {
        editor.reportFeedback('error', prepared.errors[0]);
        return;
      }
      const meta = editor.getDiagramModel().getMetadata();
      const filename = buildSafeJsonFilename(meta.name, meta.diagramType);
      const blob = new Blob([prepared.jsonText], { type: 'application/json;charset=utf-8' });
      downloadBlob(blob, filename);
      editor.reportFeedback('ok', `Documento exportado a JSON (${filename}).`);
    });
  }

  if (btnOpenJson && jsonFileInput) {
    btnOpenJson.addEventListener('click', async () => {
      if (!(await onBeforeOpenLocalJson())) {
        return;
      }
      jsonFileInput.value = '';
      jsonFileInput.click();
    });

    jsonFileInput.addEventListener('change', async () => {
      const file = jsonFileInput.files && jsonFileInput.files[0];
      if (!file) {
        return;
      }
      if (file.size > MAX_JSON_FILE_BYTES) {
        editor.reportFeedback(
          'error',
          `Archivo demasiado grande (${file.size} bytes; límite ${MAX_JSON_FILE_BYTES} bytes). El diagrama activo permanece intacto.`
        );
        return;
      }
      try {
        const rawText = await file.text();
        const parsed = parseAndValidateDiagramJson(rawText);
        if (!parsed.isValid) {
          editor.reportFeedback('error', `Error al abrir JSON: ${parsed.errors[0]}`);
          return;
        }
        const loaded = editor.loadDocument(parsed.document);
        if (loaded.isValid) {
          onAfterOpenLocalJson();
        }
      } catch (error) {
        editor.reportFeedback(
          'error',
          `No se pudo leer el archivo JSON: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
  }

  if (btnExportPng) {
    btnExportPng.addEventListener('click', async () => {
      try {
        const { blob } = await exportDiagramToPngBlob(editor);
        const meta = editor.getDiagramModel().getMetadata();
        const filename = buildSafePngFilename(meta.name, meta.diagramType);
        downloadBlob(blob, filename);
        editor.reportFeedback('ok', `Diagrama exportado a PNG limpio (${filename}).`);
      } catch (error) {
        editor.reportFeedback(
          'error',
          `Error al exportar PNG: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
  }
}

/**
 * Controlador accesible del diálogo nativo `<dialog id="confirm-action-dialog">`.
 * Sustituye los avisos modales nativos del navegador conservando teclado (`Escape`, `Tab`), gestión de foco y texto seguro.
 *
 * @param {{ doc?: Document }} [options]
 */
export function createConfirmDialogController({ doc = document } = {}) {
  const dialog = doc.getElementById('confirm-action-dialog');
  const titleEl = doc.getElementById('confirm-dialog-title');
  const messageEl = doc.getElementById('confirm-dialog-message');
  const btnClose = doc.getElementById('btn-close-confirm-dialog');
  const btnCancel = doc.getElementById('btn-cancel-confirm-dialog');
  const btnAccept = doc.getElementById('btn-accept-confirm-dialog');

  let pendingResolve = null;
  let previouslyFocused = null;

  function finish(result) {
    const resolve = pendingResolve;
    pendingResolve = null;
    if (dialog && dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
    if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
      previouslyFocused.focus();
    }
    previouslyFocused = null;
    if (resolve) {
      resolve(result);
    }
  }

  if (btnAccept) {
    btnAccept.addEventListener('click', () => finish(true));
  }
  if (btnCancel) {
    btnCancel.addEventListener('click', () => finish(false));
  }
  if (btnClose) {
    btnClose.addEventListener('click', () => finish(false));
  }
  if (dialog) {
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
  }

  function requestConfirmation({
    title = 'Confirmar acción',
    message = '',
    confirmLabel = 'Confirmar',
    cancelLabel = 'Cancelar',
    tone = 'primary'
  } = {}) {
    if (!dialog || typeof dialog.showModal !== 'function') {
      return Promise.resolve(true);
    }
    if (pendingResolve) {
      finish(false);
    }

    previouslyFocused = doc.activeElement || null;
    if (titleEl) {
      titleEl.textContent = title;
    }
    if (messageEl) {
      messageEl.textContent = message;
    }
    if (btnCancel) {
      btnCancel.textContent = cancelLabel;
    }
    if (btnAccept) {
      btnAccept.textContent = confirmLabel;
      btnAccept.classList.toggle('btn-danger', tone === 'danger');
      btnAccept.classList.toggle('btn-primary', tone !== 'danger');
    }

    return new Promise((resolve) => {
      pendingResolve = resolve;
      dialog.showModal();
      if (btnCancel && typeof btnCancel.focus === 'function') {
        btnCancel.focus();
      }
    });
  }

  return { requestConfirmation };
}

/**
 * Restaura primero la sesión vigente y, si existe `?diagram=ID` en la URL, intenta recuperar
 * la última versión persistida del diagrama sin perder un estado seguro ante errores.
 */
export async function restoreInitialSessionAndDiagram({
  cloudController,
  requestedDiagramId,
  editor,
  onSyncUrl = () => {}
}) {
  const user = await cloudController.restoreSession();
  if (!requestedDiagramId) {
    return null;
  }

  if (!user) {
    onSyncUrl(null);
    editor.reportFeedback(
      'info',
      'Inicia sesión para abrir el diagrama solicitado desde el enlace.'
    );
    return null;
  }

  try {
    return await cloudController.openCloudDiagram(requestedDiagramId);
  } catch {
    onSyncUrl(null);
    return null;
  }
}

/**
 * Conecta los controles de cuenta, diálogos de autenticación, guardado en MongoDB
 * y listado «Mis diagramas» (UML-08).
 */
export function bindCloudControls({
  doc = document,
  editor,
  cloudController,
  confirmDiscard = () => true,
  confirmDelete = () => Promise.resolve(true)
}) {
  const modeSelect = doc.getElementById('diagram-mode-select');
  const btnNew = doc.getElementById('btn-new');
  const btnRestoreDemo = doc.getElementById('btn-restore-demo');
  const btnOpenJson = doc.getElementById('btn-open-json');
  const accountBadge = doc.getElementById('account-status-badge');
  const accountMenuWrapper = doc.getElementById('account-menu-wrapper');
  const accountAvatarInitial = doc.getElementById('account-avatar-initial');
  const docPersistenceBadge = doc.getElementById('document-persistence-badge');
  const btnOpenAuth = doc.getElementById('btn-open-auth');
  const btnOpenRegister = doc.getElementById('btn-open-register');
  const btnSaveCloud = doc.getElementById('btn-save-cloud');
  const btnSaveCloudAsNew = doc.getElementById('btn-save-cloud-as-new');
  const btnMyDiagrams = doc.getElementById('btn-my-diagrams');
  const btnLogout = doc.getElementById('btn-logout');

  const authDialog = doc.getElementById('auth-dialog');
  const authDialogTitle = doc.getElementById('auth-dialog-title');
  const authDialogSubtitle = doc.getElementById('auth-dialog-subtitle');
  const tabAuthLogin = doc.getElementById('tab-auth-login');
  const tabAuthRegister = doc.getElementById('tab-auth-register');
  const authError = doc.getElementById('auth-dialog-error');
  const authForm = doc.getElementById('auth-dialog-form');
  const authEmailInput = doc.getElementById('auth-email-input');
  const authPasswordInput = doc.getElementById('auth-password-input');
  const authPasswordHint = doc.getElementById('auth-password-hint');
  const btnSubmitAuth = doc.getElementById('btn-submit-auth');
  const btnCloseAuthDialog = doc.getElementById('btn-close-auth-dialog');
  const btnCancelAuth = doc.getElementById('btn-cancel-auth');

  const saveDialog = doc.getElementById('save-cloud-dialog');
  const saveModeNote = doc.getElementById('save-cloud-mode-note');
  const saveError = doc.getElementById('save-cloud-error');
  const saveForm = doc.getElementById('save-cloud-form');
  const saveTitleInput = doc.getElementById('save-cloud-title-input');
  const btnSubmitSaveCloud = doc.getElementById('btn-submit-save-cloud');
  const btnCloseSaveDialog = doc.getElementById('btn-close-save-cloud-dialog');
  const btnCancelSaveDialog = doc.getElementById('btn-cancel-save-cloud');

  const myDiagramsDialog = doc.getElementById('my-diagrams-dialog');
  const myDiagramsError = doc.getElementById('my-diagrams-error');
  const myDiagramsLoading = doc.getElementById('my-diagrams-loading');
  const myDiagramsEmpty = doc.getElementById('my-diagrams-empty');
  const myDiagramsTbody = doc.getElementById('my-diagrams-tbody');
  const myDiagramsCount = doc.getElementById('my-diagrams-count');
  const btnNewFromMyDiagrams = doc.getElementById('btn-new-from-my-diagrams');
  const btnRefreshMyDiagrams = doc.getElementById('btn-refresh-my-diagrams');
  const btnCloseMyDiagrams = doc.getElementById('btn-close-my-diagrams');
  const btnDoneMyDiagrams = doc.getElementById('btn-done-my-diagrams');

  let authMode = 'login';
  let saveAsNewMode = false;

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    if (authDialogTitle) {
      authDialogTitle.textContent = authMode === 'register' ? 'Crear cuenta' : 'Iniciar sesión';
    }
    if (authDialogSubtitle) {
      authDialogSubtitle.textContent =
        authMode === 'register'
          ? 'Regístrate con tu correo y una contraseña segura para guardar tus diagramas.'
          : 'Accede a tu cuenta para guardar y recuperar tus diagramas UML.';
    }
    if (btnSubmitAuth) {
      btnSubmitAuth.textContent = authMode === 'register' ? 'Crear cuenta' : 'Iniciar sesión';
    }
    if (authPasswordHint) {
      authPasswordHint.hidden = authMode !== 'register';
    }
    if (tabAuthLogin && tabAuthRegister) {
      const isLogin = authMode === 'login';
      tabAuthLogin.classList.toggle('palette-button-active', isLogin);
      tabAuthLogin.setAttribute('aria-selected', String(isLogin));
      tabAuthRegister.classList.toggle('palette-button-active', !isLogin);
      tabAuthRegister.setAttribute('aria-selected', String(!isLogin));
    }
    if (authPasswordInput) {
      authPasswordInput.setAttribute(
        'autocomplete',
        authMode === 'register' ? 'new-password' : 'current-password'
      );
    }
    if (authError) {
      authError.hidden = true;
      authError.textContent = '';
    }
  }

  function renderMyDiagramsRows(diagrams) {
    if (myDiagramsCount) {
      myDiagramsCount.textContent =
        diagrams.length === 1 ? '1 diagrama guardado' : `${diagrams.length} diagramas guardados`;
    }
    if (!myDiagramsTbody) {
      return;
    }
    myDiagramsTbody.replaceChildren();
    if (myDiagramsEmpty) {
      myDiagramsEmpty.hidden = diagrams.length > 0;
    }

    for (const item of diagrams) {
      const tr = doc.createElement('tr');

      const tdTitle = doc.createElement('td');
      const titleWrap = doc.createElement('span');
      titleWrap.className = 'cloud-row-title-cell';
      const typeIcon = createUmlIcon(item.diagramType, { doc, className: 'ui-icon ui-icon-sm' });
      if (typeIcon) {
        titleWrap.appendChild(typeIcon);
      }
      const titleText = doc.createElement('span');
      titleText.textContent = item.title;
      titleWrap.appendChild(titleText);
      tdTitle.appendChild(titleWrap);

      const tdType = doc.createElement('td');
      tdType.textContent = item.diagramType === 'deployment' ? 'Despliegue' : 'Casos de Uso';

      const tdUpdated = doc.createElement('td');
      tdUpdated.textContent = new Date(item.updatedAt).toLocaleString('es-ES');

      const tdActions = doc.createElement('td');
      const actionsWrap = doc.createElement('div');
      actionsWrap.className = 'cloud-row-actions';

      const btnOpen = doc.createElement('button');
      btnOpen.type = 'button';
      btnOpen.className = 'btn btn-primary';
      btnOpen.textContent = 'Abrir';
      btnOpen.addEventListener('click', async () => {
        if (!(await confirmDiscard(`abrir "${item.title}"`))) {
          return;
        }
        try {
          await cloudController.openCloudDiagram(item.id);
          if (myDiagramsDialog && typeof myDiagramsDialog.close === 'function') {
            myDiagramsDialog.close();
          }
        } catch (error) {
          if (myDiagramsError) {
            myDiagramsError.textContent = error instanceof Error ? error.message : String(error);
            myDiagramsError.hidden = false;
          }
        }
      });

      const btnDel = doc.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'btn btn-danger';
      btnDel.textContent = 'Eliminar';
      btnDel.addEventListener('click', async () => {
        if (!(await confirmDelete(item.title))) {
          return;
        }
        try {
          await cloudController.deleteCloudDiagram(item.id);
          renderMyDiagramsRows(cloudController.getState().diagramsList);
        } catch (error) {
          if (myDiagramsError) {
            myDiagramsError.textContent = error instanceof Error ? error.message : String(error);
            myDiagramsError.hidden = false;
          }
        }
      });

      actionsWrap.appendChild(btnOpen);
      actionsWrap.appendChild(btnDel);
      tdActions.appendChild(actionsWrap);

      tr.appendChild(tdTitle);
      tr.appendChild(tdType);
      tr.appendChild(tdUpdated);
      tr.appendChild(tdActions);
      myDiagramsTbody.appendChild(tr);
    }
  }

  function syncCloudUi() {
    const state = cloudController.getState();
    const isAuthenticated = Boolean(state.user);

    if (accountBadge) {
      if (isAuthenticated) {
        accountBadge.textContent = state.user.email;
        accountBadge.classList.add('account-badge-authenticated');
      } else {
        accountBadge.textContent = 'Invitado';
        accountBadge.classList.remove('account-badge-authenticated');
      }
    }
    if (accountMenuWrapper) {
      accountMenuWrapper.hidden = !isAuthenticated;
    }
    if (accountAvatarInitial && isAuthenticated && state.user.email) {
      accountAvatarInitial.textContent = state.user.email.slice(0, 1).toUpperCase();
    }
    if (docPersistenceBadge) {
      const feedback = editor.getStatusFeedback();
      if (!isAuthenticated || !state.activeCloudDiagram) {
        docPersistenceBadge.textContent = state.isDirty ? 'Documento local · Sin guardar' : 'Documento local';
        docPersistenceBadge.className = state.isDirty
          ? 'persistence-pill persistence-pill-dirty'
          : 'persistence-pill';
      } else if (state.isBusy) {
        docPersistenceBadge.textContent = 'Guardando…';
        docPersistenceBadge.className = 'persistence-pill persistence-pill-saving';
      } else if (feedback && feedback.level === 'error') {
        docPersistenceBadge.textContent = 'Error de guardado';
        docPersistenceBadge.className = 'persistence-pill persistence-pill-error';
      } else if (state.isDirty) {
        docPersistenceBadge.textContent = 'Cambios sin guardar';
        docPersistenceBadge.className = 'persistence-pill persistence-pill-dirty';
      } else {
        docPersistenceBadge.textContent = 'Cambios guardados';
        docPersistenceBadge.className = 'persistence-pill persistence-pill-saved';
      }
    }

    if (btnOpenAuth) {
      btnOpenAuth.hidden = isAuthenticated;
    }
    if (btnOpenRegister) {
      btnOpenRegister.hidden = isAuthenticated;
    }
    if (btnSaveCloud) {
      btnSaveCloud.hidden = !isAuthenticated;
      btnSaveCloud.disabled = state.isBusy;
      btnSaveCloud.textContent = state.activeCloudDiagram
        ? 'Actualizar diagrama'
        : 'Guardar diagrama';
    }
    if (btnSaveCloudAsNew) {
      btnSaveCloudAsNew.hidden = !isAuthenticated || !state.activeCloudDiagram;
      btnSaveCloudAsNew.disabled = state.isBusy;
    }
    if (btnMyDiagrams) {
      btnMyDiagrams.hidden = !isAuthenticated;
      btnMyDiagrams.disabled = state.isBusy;
    }
    if (btnLogout) {
      btnLogout.hidden = !isAuthenticated;
      btnLogout.disabled = state.isBusy;
    }
    if (btnSubmitAuth) {
      btnSubmitAuth.disabled = state.isBusy;
    }
    if (btnSubmitSaveCloud) {
      btnSubmitSaveCloud.disabled = state.isBusy;
    }
    if (btnRefreshMyDiagrams) {
      btnRefreshMyDiagrams.disabled = state.isBusy;
    }
    if (modeSelect) {
      modeSelect.disabled = state.isBusy;
    }
    if (btnNew) {
      btnNew.disabled = state.isBusy;
    }
    if (btnRestoreDemo) {
      btnRestoreDemo.disabled = state.isBusy;
    }
    if (btnOpenJson) {
      btnOpenJson.disabled = state.isBusy;
    }
    if (!isAuthenticated && myDiagramsTbody) {
      myDiagramsTbody.replaceChildren();
    }
  }

  if (btnOpenAuth && authDialog) {
    btnOpenAuth.addEventListener('click', () => {
      setAuthMode('login');
      if (authPasswordInput) {
        authPasswordInput.value = '';
      }
      if (typeof authDialog.showModal === 'function') {
        authDialog.showModal();
      }
    });
  }
  if (btnOpenRegister && authDialog) {
    btnOpenRegister.addEventListener('click', () => {
      setAuthMode('register');
      if (authPasswordInput) {
        authPasswordInput.value = '';
      }
      if (typeof authDialog.showModal === 'function') {
        authDialog.showModal();
      }
    });
  }
  if (tabAuthLogin) {
    tabAuthLogin.addEventListener('click', () => setAuthMode('login'));
  }
  if (tabAuthRegister) {
    tabAuthRegister.addEventListener('click', () => setAuthMode('register'));
  }
  for (const closeBtn of [btnCloseAuthDialog, btnCancelAuth]) {
    if (closeBtn && authDialog) {
      closeBtn.addEventListener('click', () => authDialog.close());
    }
  }

  if (authForm) {
    authForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (authError) {
        authError.hidden = true;
        authError.textContent = '';
      }
      const email = authEmailInput ? authEmailInput.value : '';
      const password = authPasswordInput ? authPasswordInput.value : '';
      try {
        if (authMode === 'register') {
          await cloudController.register(email, password);
        } else {
          await cloudController.login(email, password);
        }
        if (authPasswordInput) {
          authPasswordInput.value = '';
        }
        if (authDialog && typeof authDialog.close === 'function') {
          authDialog.close();
        }
      } catch (error) {
        if (authError) {
          authError.textContent = error instanceof Error ? error.message : String(error);
          authError.hidden = false;
        }
      }
    });
  }

  function openSaveDialog(asNew) {
    saveAsNewMode = asNew;
    const state = cloudController.getState();
    const meta = editor.getDiagramModel().getMetadata();
    if (saveTitleInput) {
      saveTitleInput.value =
        (!asNew && state.activeCloudDiagram && state.activeCloudDiagram.title) ||
        meta.name ||
        'Diagrama UML';
    }
    if (saveModeNote) {
      saveModeNote.textContent =
        state.activeCloudDiagram && !asNew
          ? `Se actualizará el diagrama existente "${state.activeCloudDiagram.title}" (revisión ${state.activeCloudDiagram.revision}).`
          : 'Se creará un nuevo diagrama guardado en tu cuenta.';
    }
    if (saveError) {
      saveError.hidden = true;
      saveError.textContent = '';
    }
    if (saveDialog && typeof saveDialog.showModal === 'function') {
      saveDialog.showModal();
    }
  }

  if (btnSaveCloud) {
    btnSaveCloud.addEventListener('click', () => openSaveDialog(false));
  }
  if (btnSaveCloudAsNew) {
    btnSaveCloudAsNew.addEventListener('click', () => openSaveDialog(true));
  }
  for (const closeBtn of [btnCloseSaveDialog, btnCancelSaveDialog]) {
    if (closeBtn && saveDialog) {
      closeBtn.addEventListener('click', () => saveDialog.close());
    }
  }

  if (saveForm) {
    saveForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (saveError) {
        saveError.hidden = true;
        saveError.textContent = '';
      }
      const title = saveTitleInput ? saveTitleInput.value : '';
      try {
        await cloudController.saveCurrentDiagram({ title, asNew: saveAsNewMode });
        if (saveDialog && typeof saveDialog.close === 'function') {
          saveDialog.close();
        }
      } catch (error) {
        if (saveError) {
          saveError.textContent = error instanceof Error ? error.message : String(error);
          saveError.hidden = false;
        }
      }
    });
  }

  async function loadAndShowMyDiagrams() {
    if (myDiagramsError) {
      myDiagramsError.hidden = true;
      myDiagramsError.textContent = '';
    }
    if (myDiagramsLoading) {
      myDiagramsLoading.hidden = false;
    }
    if (myDiagramsEmpty) {
      myDiagramsEmpty.hidden = true;
    }
    if (myDiagramsDialog && !myDiagramsDialog.open && typeof myDiagramsDialog.showModal === 'function') {
      myDiagramsDialog.showModal();
    }
    try {
      const diagrams = await cloudController.refreshDiagrams();
      renderMyDiagramsRows(diagrams);
    } catch (error) {
      if (myDiagramsError) {
        myDiagramsError.textContent = error instanceof Error ? error.message : String(error);
        myDiagramsError.hidden = false;
      }
    } finally {
      if (myDiagramsLoading) {
        myDiagramsLoading.hidden = true;
      }
    }
  }

  if (btnMyDiagrams) {
    btnMyDiagrams.addEventListener('click', loadAndShowMyDiagrams);
  }
  if (btnRefreshMyDiagrams) {
    btnRefreshMyDiagrams.addEventListener('click', loadAndShowMyDiagrams);
  }
  if (btnNewFromMyDiagrams) {
    btnNewFromMyDiagrams.addEventListener('click', () => {
      if (myDiagramsDialog && typeof myDiagramsDialog.close === 'function') {
        myDiagramsDialog.close();
      }
      if (btnNew) {
        btnNew.click();
      }
    });
  }
  for (const closeBtn of [btnCloseMyDiagrams, btnDoneMyDiagrams]) {
    if (closeBtn && myDiagramsDialog) {
      closeBtn.addEventListener('click', () => myDiagramsDialog.close());
    }
  }

  if (btnLogout) {
    btnLogout.addEventListener('click', async () => {
      if (!(await confirmDiscard('cerrar sesión'))) {
        return;
      }
      try {
        await cloudController.logout();
      } catch {
        // El mensaje de error y reintento ya fue informado por CloudSessionController
      }
    });
  }

  return { syncCloudUi };
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', initApp);
}
