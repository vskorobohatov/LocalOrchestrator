/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Path prefix the GUI is served under (e.g. "/apps/orchestrator" behind nginx). */
  readonly VITE_APP_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}