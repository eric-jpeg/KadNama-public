import type { ScanRecord } from './types'

const DB_NAME = 'kadnama'
const DB_VERSION = 1
const STORE_NAME = 'scans'

export class ScanStore {
  private dbPromise: Promise<IDBDatabase> | null = null

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('This browser does not support local storage (IndexedDB).'))
        return
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' })
          store.createIndex('createdAt', 'createdAt')
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('Could not open local storage.'))
      request.onblocked = () => reject(new Error('Local storage is blocked by another open tab.'))
    }).catch((error) => {
      this.dbPromise = null
      throw error
    })
    return this.dbPromise
  }

  private async run<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode)
      const request = operation(tx.objectStore(STORE_NAME))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('Local storage request failed.'))
      tx.onabort = () => reject(tx.error ?? new Error('Local storage transaction was aborted.'))
    })
  }

  async getAll(): Promise<ScanRecord[]> {
    const records = await this.run<ScanRecord[]>('readonly', (store) => store.getAll())
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  async add(record: ScanRecord): Promise<void> {
    await this.run('readwrite', (store) => store.add(record))
  }

  async put(record: ScanRecord): Promise<void> {
    await this.run('readwrite', (store) => store.put(record))
  }

  async delete(id: string): Promise<void> {
    await this.run('readwrite', (store) => store.delete(id))
  }

  async clear(): Promise<void> {
    await this.run('readwrite', (store) => store.clear())
  }
}
