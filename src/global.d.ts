export {}

declare global {
  interface Window {
    api: {
      loadPrices: () => Promise<PriceDatabase>
      savePrices: (payload: { db: PriceDatabase; user: string | null }) => Promise<void>
      loadUsers: () => Promise<string[]>
      saveUsers: (users: string[]) => Promise<string[]>
      getConfig: () => Promise<AppConfig>
      updateConfig: (nextConfig: Partial<AppConfig>) => Promise<AppConfig>
      tryLock: (user: string) => Promise<LockResult>
      heartbeatLock: (user: string) => Promise<LockResult>
      releaseLock: (user: string) => Promise<LockResult>
      getLockStatus: () => Promise<{ lock: LockInfo | null; stale: boolean; offline?: boolean }>
      pickExcelFile: () => Promise<string | null>
      importExcel: (filePath: string, sheetName?: string) => Promise<ExcelData>
      exportExcel: (items: PriceItem[]) => Promise<string | null>
      getExcelSheets: (filePath: string) => Promise<string[]>
      exportSheet: (payload: { rows: (string | number)[][]; filename?: string }) => Promise<string | null>
      getPricesVersion: () => Promise<string | null>
      backupPrices: () => Promise<string | null>
      windowClose: () => Promise<void>
      windowMinimize: () => Promise<void>
      windowToggleMaximize: () => Promise<void>
      checkUpdates: () => Promise<{ status: string; version?: string; message?: string }>
      downloadUpdate: () => Promise<void>
      installUpdate: () => Promise<void>
      getUpdateState: () => Promise<UpdateState>
      whatsNewCheck: () => Promise<{ version: string; show: boolean }>
      whatsNewMarkSeen: () => Promise<void>
      onUpdateEvent: (callback: (data: UpdateState) => void) => () => void
      checkClaudeMcp: () => Promise<ClaudeMcpReport>
      repairClaudeMcp: () => Promise<{ ok: boolean; updated?: boolean; error?: string }>
    }
  }

  interface ClaudeMcpCheck {
    id: string
    label: string
    status: 'ok' | 'warn' | 'error' | 'info'
    detail: string
    fix?: string
  }

  interface ClaudeMcpReport {
    ok: boolean
    checks: ClaudeMcpCheck[]
    checkedAt: string
  }

  interface AppConfig {
    dataDir: string
    lockTimeoutMin: number
    /** Serveur NEXUS partage (vide : fichiers du dossier de donnees) */
    serveur?: string
    jetonServeur?: string
  }

  interface LockInfo {
    user: string
    machine?: string
    pid?: number
    since?: string
    heartbeat?: string
  }

  interface LockResult {
    ok: boolean
    reason?: string
    lock?: LockInfo | null
    released?: boolean
  }

  interface PriceHistoryEntry {
    price: number
    updatedAt: string
    updatedBy: string
  }

  interface PriceItem {
    ref: string
    name: string
    unit: string
    price: number
    category?: string
    supplier?: string
    keywords?: string[]
    updatedAt?: string
    updatedBy?: string
    history?: PriceHistoryEntry[]
    /** Prix d'achat precis par secteur (id -> prix), prioritaire sur le coefficient du secteur */
    prixSecteurs?: Record<string, number>
  }

  /** Secteur geographique de chantier (voir src/secteurs.ts) */
  interface Secteur {
    id: string
    nom: string
    /** Coefficient applique aux prix de reference (1 pour le secteur de reference) */
    coefMateriel: number
    /** Coefficient de marge du secteur (absent = defaut du calculateur) */
    marge?: number
    /** Taux horaire de pose EUR/h du secteur (absent = defaut du calculateur) */
    taux?: number
  }

  interface SecteursConfig {
    reference: string
    liste: Secteur[]
  }

  interface PriceDatabase {
    meta: {
      version: number
      currency: string
      priceType: string
      updatedAt?: string
      updatedBy?: string
      secteurs?: SecteursConfig
    }
    items: PriceItem[]
  }

  interface UpdateState {
    state: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error'
    currentVersion: string
    version?: string
    releaseDate?: string
    releaseNotes?: string
    progress?: { percent: number; transferred?: number; total?: number; bytesPerSecond?: number }
    message?: string
  }

  interface ExcelData {
    sheetName: string
    sheetNames: string[]
    rows: Array<Array<string | number | boolean | Date>>
    columns: string[]
  }
}
