import { Injectable } from '@angular/core';
import type { ReportCategoryValue } from '../constants/catalogs';
import type { ProcessedMedia } from '../utils/media';

const DATABASE_NAME = 'conectard-offline';
const DATABASE_VERSION = 1;
const STORE_NAME = 'report-drafts';

export interface ReportDraftValues {
  title: string;
  category: ReportCategoryValue | '';
  description: string;
  latitude: number | null;
  longitude: number | null;
  address: string;
  province: string;
  municipality: string;
  sector: string;
  is_anonymous: boolean;
}

export interface OfflineReportDraft {
  ownerId: string;
  savedAt: string;
  values: ReportDraftValues;
  media: ProcessedMedia[];
}

/** Guarda un borrador privado en este dispositivo, incluidas las fotos ya procesadas. */
@Injectable({ providedIn: 'root' })
export class ReportDraftService {
  async load(ownerId: string): Promise<OfflineReportDraft | null> {
    const db = await this.open();
    try {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const result = await this.request<OfflineReportDraft | undefined>(transaction.objectStore(STORE_NAME).get(ownerId));
      return result ?? null;
    } finally {
      db.close();
    }
  }

  async save(draft: OfflineReportDraft): Promise<void> {
    const db = await this.open();
    try {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put(draft, draft.ownerId);
      await this.transactionDone(transaction);
    } finally {
      db.close();
    }
  }

  async clear(ownerId: string): Promise<void> {
    const db = await this.open();
    try {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(ownerId);
      await this.transactionDone(transaction);
    } finally {
      db.close();
    }
  }

  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') return Promise.reject(new Error('El almacenamiento sin conexión no está disponible.'));
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('No se pudo abrir el almacenamiento del borrador.'));
      request.onblocked = () => reject(new Error('Cierra otras pestañas de ConectaRD para actualizar el almacenamiento.'));
    });
  }

  private request<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('No se pudo leer el borrador.'));
    });
  }

  private transactionDone(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('No se pudo guardar el borrador.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Se canceló el guardado del borrador.'));
    });
  }
}
