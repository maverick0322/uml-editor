/**
 * Servicio de persistencia de diagramas UML en MongoDB.
 * Reutiliza `parseAndValidateDiagramJson` y `MAX_JSON_FILE_BYTES` del núcleo compartido
 * para evitar duplicar reglas semánticas UML en el servidor.
 */

import { ObjectId } from 'mongodb';
import { COLLECTIONS } from '../db/mongoClient.js';
import {
  MAX_JSON_FILE_BYTES,
  getUtf8ByteLength,
  parseAndValidateDiagramJson
} from '../../js/io/JsonSerializer.js';

export const MAX_DIAGRAM_TITLE_LENGTH = 160;

export class DiagramServiceError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function parseObjectId(rawId) {
  if (typeof rawId !== 'string' || !ObjectId.isValid(rawId) || new ObjectId(rawId).toHexString() !== rawId) {
    throw new DiagramServiceError(400, 'INVALID_DIAGRAM_ID', 'El identificador de diagrama no es válido.');
  }
  return new ObjectId(rawId);
}

function normalizeAndValidateTitle(rawTitle, fallbackName) {
  const candidate = rawTitle !== undefined ? rawTitle : fallbackName;
  if (typeof candidate !== 'string') {
    throw new DiagramServiceError(400, 'INVALID_TITLE', 'El título del diagrama debe ser una cadena de texto.');
  }
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DIAGRAM_TITLE_LENGTH) {
    throw new DiagramServiceError(
      400,
      'INVALID_TITLE',
      `El título del diagrama debe tener entre 1 y ${MAX_DIAGRAM_TITLE_LENGTH} caracteres.`
    );
  }
  return trimmed;
}

function validateAndNormalizeDocument(rawDocument, explicitTitle) {
  if (!rawDocument || typeof rawDocument !== 'object' || Array.isArray(rawDocument)) {
    throw new DiagramServiceError(400, 'INVALID_DOCUMENT', 'El campo "document" debe ser un objeto UML válido.');
  }

  const normalizedTitle = normalizeAndValidateTitle(explicitTitle, rawDocument.name);
  const candidateDocument = {
    ...rawDocument,
    name: normalizedTitle
  };

  let serializedFormatted;
  try {
    serializedFormatted = JSON.stringify(candidateDocument, null, 2);
  } catch {
    throw new DiagramServiceError(400, 'INVALID_DOCUMENT', 'El documento UML no es serializable a JSON.');
  }

  if (getUtf8ByteLength(serializedFormatted) > MAX_JSON_FILE_BYTES) {
    throw new DiagramServiceError(
      413,
      'DOCUMENT_TOO_LARGE',
      `El documento UML formateado supera el límite máximo permitido de ${MAX_JSON_FILE_BYTES} bytes.`
    );
  }

  const validation = parseAndValidateDiagramJson(serializedFormatted);
  if (!validation.isValid) {
    throw new DiagramServiceError(
      422,
      'INVALID_UML_DOCUMENT',
      validation.errors[0] || 'El documento UML no cumple el contrato normativo.',
      validation.errors
    );
  }

  return {
    title: normalizedTitle,
    diagramType: validation.document.diagramType,
    document: validation.document
  };
}

function toDiagramSummary(doc) {
  return {
    id: doc._id.toHexString(),
    title: doc.title,
    diagramType: doc.diagramType,
    revision: doc.revision,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

/**
 * Crea el servicio CRUD de diagramas aislado por propietario (`ownerId`).
 *
 * @param {{ db: import('mongodb').Db }} deps
 */
export function createDiagramService({ db }) {
  const diagramsCol = db.collection(COLLECTIONS.diagrams);

  async function listDiagrams(ownerId) {
    const docs = await diagramsCol
      .find(
        { ownerId },
        {
          projection: {
            title: 1,
            diagramType: 1,
            revision: 1,
            createdAt: 1,
            updatedAt: 1
          }
        }
      )
      .sort({ updatedAt: -1 })
      .toArray();
    return docs.map(toDiagramSummary);
  }

  async function createDiagram(ownerId, { title, document }) {
    const validated = validateAndNormalizeDocument(document, title);
    const now = new Date();
    const record = {
      ownerId,
      title: validated.title,
      diagramType: validated.diagramType,
      revision: 1,
      document: validated.document,
      createdAt: now,
      updatedAt: now
    };

    const insertRes = await diagramsCol.insertOne(record);
    return {
      ...toDiagramSummary({ ...record, _id: insertRes.insertedId }),
      document: validated.document
    };
  }

  async function getDiagram(ownerId, rawId) {
    const _id = parseObjectId(rawId);
    const doc = await diagramsCol.findOne({ _id, ownerId });
    if (!doc) {
      throw new DiagramServiceError(404, 'DIAGRAM_NOT_FOUND', 'Diagrama no encontrado.');
    }
    return {
      ...toDiagramSummary(doc),
      document: doc.document
    };
  }

  async function updateDiagram(ownerId, rawId, { title, document, expectedRevision }) {
    const _id = parseObjectId(rawId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new DiagramServiceError(
        400,
        'INVALID_REVISION',
        'El parámetro obligatorio "expectedRevision" debe ser un entero positivo.'
      );
    }

    const validated = validateAndNormalizeDocument(document, title);
    const now = new Date();

    const filter = { _id, ownerId, revision: expectedRevision };

    const updatedDoc = await diagramsCol.findOneAndUpdate(
      filter,
      {
        $set: {
          title: validated.title,
          diagramType: validated.diagramType,
          document: validated.document,
          updatedAt: now
        },
        $inc: { revision: 1 }
      },
      { returnDocument: 'after' }
    );

    if (!updatedDoc) {
      const existingOwned = await diagramsCol.findOne({ _id, ownerId }, { projection: { revision: 1 } });
      if (existingOwned) {
        throw new DiagramServiceError(
          409,
          'REVISION_CONFLICT',
          'El diagrama fue modificado en otra sesión o pestaña. Recárgalo antes de guardar.',
          { currentRevision: existingOwned.revision }
        );
      }
      throw new DiagramServiceError(404, 'DIAGRAM_NOT_FOUND', 'Diagrama no encontrado.');
    }

    return {
      ...toDiagramSummary(updatedDoc),
      document: updatedDoc.document
    };
  }

  async function deleteDiagram(ownerId, rawId) {
    const _id = parseObjectId(rawId);
    const res = await diagramsCol.deleteOne({ _id, ownerId });
    if (res.deletedCount === 0) {
      throw new DiagramServiceError(404, 'DIAGRAM_NOT_FOUND', 'Diagrama no encontrado.');
    }
    return { deleted: true, id: rawId };
  }

  return {
    listDiagrams,
    createDiagram,
    getDiagram,
    updateDiagram,
    deleteDiagram
  };
}
