/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly SUPABASE_URL?: string;
  readonly SUPABASE_ANON_KEY?: string;
  readonly TURN_URL?: string;
  readonly TURN_USER?: string;
  readonly TURN_PASS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
