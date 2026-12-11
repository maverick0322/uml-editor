/**
 * Fábrica segura de iconografía SVG nativa para elementos/relaciones UML y controles de interfaz.
 * Construye nodos SVG mediante `createElementNS` (sin `innerHTML`).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_SHAPES = Object.freeze({
  // Elementos de Casos de Uso
  Actor: [
    { tag: 'circle', attrs: { cx: 12, cy: 5.5, r: 2.5 } },
    { tag: 'path', attrs: { d: 'M12 8v6M7 11h10M12 14l-3.5 6M12 14l3.5 6' } }
  ],
  UseCase: [
    { tag: 'ellipse', attrs: { cx: 12, cy: 12, rx: 9, ry: 5.5 } }
  ],
  SystemBoundary: [
    { tag: 'rect', attrs: { x: 4, y: 4, width: 16, height: 16, rx: 1.5 } },
    { tag: 'path', attrs: { d: 'M4 8.5h16' } }
  ],
  Comment: [
    { tag: 'path', attrs: { d: 'M5 4h10l4 4v12H5zM15 4v4h4' } }
  ],

  // Elementos de Despliegue
  Node: [
    { tag: 'path', attrs: { d: 'M4 8l3-3h13v11l-3 3H4V8zM4 8h13v11M17 8l3-3' } }
  ],
  Device: [
    { tag: 'path', attrs: { d: 'M4 8l3-3h13v11l-3 3H4V8zM4 8h13v11M17 8l3-3' } },
    { tag: 'rect', attrs: { x: 7, y: 11, width: 7, height: 5, rx: 0.5 } }
  ],
  ExecutionEnvironment: [
    { tag: 'path', attrs: { d: 'M4 8l3-3h13v11l-3 3H4V8zM4 8h13v11M17 8l3-3' } },
    { tag: 'circle', attrs: { cx: 10.5, cy: 13.5, r: 2.2 } }
  ],
  Artifact: [
    { tag: 'rect', attrs: { x: 4, y: 4, width: 16, height: 16, rx: 1 } },
    { tag: 'path', attrs: { d: 'M13 7h4l1.5 1.5V13H13z' } }
  ],
  DeploymentSpecification: [
    { tag: 'rect', attrs: { x: 4, y: 4, width: 16, height: 16, rx: 1 } },
    { tag: 'path', attrs: { d: 'M4 9h16M7 13h10M7 16.5h7' } }
  ],

  // Relaciones UML
  Association: [
    { tag: 'path', attrs: { d: 'M4 16L20 8' } }
  ],
  CommunicationPath: [
    { tag: 'path', attrs: { d: 'M4 12h16' } },
    { tag: 'circle', attrs: { cx: 5, cy: 12, r: 1.5 } },
    { tag: 'circle', attrs: { cx: 19, cy: 12, r: 1.5 } }
  ],
  Include: [
    { tag: 'path', attrs: { d: 'M4 12h15', 'stroke-dasharray': '3 2' } },
    { tag: 'path', attrs: { d: 'M14 8l5 4-5 4' } }
  ],
  Extend: [
    { tag: 'path', attrs: { d: 'M4 12h15', 'stroke-dasharray': '3 2' } },
    { tag: 'path', attrs: { d: 'M14 8l5 4-5 4' } }
  ],
  Deployment: [
    { tag: 'path', attrs: { d: 'M4 12h15', 'stroke-dasharray': '3 2' } },
    { tag: 'path', attrs: { d: 'M14 8l5 4-5 4' } }
  ],
  Manifestation: [
    { tag: 'path', attrs: { d: 'M4 12h15', 'stroke-dasharray': '3 2' } },
    { tag: 'path', attrs: { d: 'M14 8l5 4-5 4' } }
  ],
  Dependency: [
    { tag: 'path', attrs: { d: 'M4 12h15', 'stroke-dasharray': '3 2' } },
    { tag: 'path', attrs: { d: 'M14 8l5 4-5 4' } }
  ],
  Generalization: [
    { tag: 'path', attrs: { d: 'M4 12h10' } },
    { tag: 'polygon', attrs: { points: '14,8 20,12 14,16' } }
  ],
  CommentLink: [
    { tag: 'path', attrs: { d: 'M4 16L20 8', 'stroke-dasharray': '2 2.5' } }
  ],

  // Tipos de diagrama y UI
  'use-case': [
    { tag: 'circle', attrs: { cx: 6.5, cy: 7, r: 2 } },
    { tag: 'path', attrs: { d: 'M6.5 9v5M4 11h5M6.5 14l-2 4M6.5 14l2 4M10 11h3' } },
    { tag: 'ellipse', attrs: { cx: 17, cy: 11, rx: 4.5, ry: 3 } }
  ],
  deployment: [
    { tag: 'path', attrs: { d: 'M4 8l3-3h13v11l-3 3H4V8zM4 8h13v11M17 8l3-3' } }
  ],
  select: [
    { tag: 'path', attrs: { d: 'M6 4l11 8-5 1.5L9.5 19z' } }
  ]
});

/**
 * Crea un elemento `<svg>` seguro con la figura correspondiente a `key`.
 *
 * @param {string} key
 * @param {{ doc?: Document, className?: string }} [options]
 * @returns {SVGSVGElement | null}
 */
export function createUmlIcon(key, { doc = typeof document !== 'undefined' ? document : null, className = 'ui-icon' } = {}) {
  if (!doc || typeof doc.createElementNS !== 'function') {
    return null;
  }
  const shapes = ICON_SHAPES[key] || ICON_SHAPES.select;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);

  for (const shape of shapes) {
    const node = doc.createElementNS(SVG_NS, shape.tag);
    for (const [attrName, attrValue] of Object.entries(shape.attrs)) {
      node.setAttribute(attrName, String(attrValue));
    }
    svg.appendChild(node);
  }
  return svg;
}
