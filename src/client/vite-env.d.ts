/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GATE_HANDLE?: string;
  readonly VITE_GATE_POST_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
