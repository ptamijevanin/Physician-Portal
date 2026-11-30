/// <reference types="vite/client" />

interface ImportMetaEnv {  
  readonly VITE_SAP_TARGET?: string;
  readonly VITE_SAP_CLIENT?: string;
  readonly VITE_SAP_ODATA_BASE_URL?: string;
  readonly VITE_WHISPER_URL?: string;
  readonly GEMINI_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
