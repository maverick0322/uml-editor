# UML Studio — Editor de diagramas UML

Aplicación web académica para crear y editar **diagramas UML de casos de uso y de despliegue**, utilizando **HTML5 semántico, CSS3, JavaScript Vanilla (módulos ES), SVG nativo y Canvas 2D** en el frontend, junto con un servidor modular **Node.js (`node:http`) + MongoDB** (`DP-06` a `DP-12`) para cuentas de usuario, sesiones revocables y persistencia de diagramas.

> **Estado:** Incrementos **UML-00 a UML-07** aceptados (`63/63` pruebas base PASS) e incremento **UML-08** implementado (cuentas, sesiones y persistencia en MongoDB, en revisión de aceptación).

## Objetivo

Ofrecer una herramienta visual sencilla para elaborar exclusivamente los dos diagramas indicados, respetando la semántica UML 2.5.1, permitiendo trabajar como invitado o con cuenta persistente y facilitando las modificaciones académicas.

## Funcionalidades disponibles

- Dos modos especializados: **casos de uso** y **despliegue** (`UML 2.5.1`).
- Paletas de elementos y relaciones específicas de cada tipo de diagrama.
- Edición sobre Canvas y alternativas accesibles DOM: inserción, selección, movimiento, redimensionamiento, conexiones, edición de propiedades y eliminación.
- Reglas UML y validaciones estructurales compartidas en cliente y servidor.
- Zoom, desplazamiento (pan por arrastre y botones), deshacer y rehacer.
- Importar y guardar diagramas como **JSON versionado (`schemaVersion: 1`)** y exportar imágenes **PNG**.
- Registro, inicio/cierre de sesión mediante cookies `HttpOnly`, listado «Mis diagramas», guardado/actualización y borrado aislado por propietario en **MongoDB**.

## Límites tecnológicos

- Frontend en JavaScript Vanilla sin frameworks de interfaz ni bibliotecas prefabricadas de diagramación.
- Backend único en Node.js (`node:http`, sin Express ni Mongoose) con el driver oficial `mongodb`.

## Ejecución local rápida (`UML-08`)

1. Copiar `.env.example` a `.env` (ajustar credenciales si se desea).
2. Iniciar MongoDB Community: `docker compose up -d`
3. Instalar dependencias: `npm install`
4. Iniciar servidor: `npm start`
5. Abrir `http://127.0.0.1:3000`
6. Ejecutar pruebas: `npm test`

## Arquitectura y calidad

Se utilizará **un motor Canvas compartido**, con **modelo UML independiente del dibujo** y **reglas específicas por diagrama**. Se priorizan **SOLID, KISS, DRY, HTML semántico, accesibilidad, reutilización razonable, mantenibilidad, modificabilidad, extensibilidad y pruebas de regresión**. Evitamos abstracciones y dependencias innecesarias.

## Documentos del proyecto

- [`GEMINI.md`](GEMINI.md): instrucciones permanentes para Gemini como agente ejecutor.
- [`docs/PROJECT-CONTEXT.md`](docs/PROJECT-CONTEXT.md): motivación académica, alcance, usuarios y prioridades.
- [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md), [`docs/UML-CATALOG.md`](docs/UML-CATALOG.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/AUTH-PERSISTENCE-DESIGN.md`](docs/AUTH-PERSISTENCE-DESIGN.md), [`docs/openapi.yaml`](docs/openapi.yaml), [`docs/ROADMAP.md`](docs/ROADMAP.md) y [`docs/CHANGE-GUIDE.md`](docs/CHANGE-GUIDE.md): documentación técnica y operativa del proyecto.

## Ruta de desarrollo

| Incremento | Entrega prevista |
| --- | --- |
| UML-00 | Catálogo normativo y requisitos |
| UML-01 | Estructura, modelo y primer renderizado |
| UML-02 | Manipulación de elementos |
| UML-03 | Relaciones, anclajes y validaciones |
| UML-04 | Editor de casos de uso |
| UML-05 | Editor de despliegue |
| UML-06 | Historial, navegación y archivos |
| UML-07 | Pruebas integrales y preparación de la entrega |
| UML-08 | Implementación integral de cuentas, sesiones y persistencia |
| UML-09 | Validación independiente, corrección de hallazgos, aceptación y cierre |

**Gemini implementará únicamente incrementos autorizados.** Las decisiones de alcance y la aceptación técnica se realizarán fuera del agente.

## Referencias principales

- [OMG — UML 2.5.1](https://www.omg.org/spec/UML/2.5.1)
- Seidl et al. (2015), *UML @ Classroom*.
- Rosenberg y Stephens (2007), *Use Case Driven Object Modeling with UML*.
- ISO/IEC 25010:2023 (calidad del producto software).
- [MDN Web Docs](https://developer.mozilla.org/) y [WCAG 2.2](https://www.w3.org/TR/WCAG22/).

Los textos y el ejemplo didáctico de Canvas aportados para consulta no se redistribuyen íntegramente en este repositorio público sin verificar los permisos correspondientes.
