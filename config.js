// Ligação ao Supabase (projeto "viana3d").
// A "anon key" é pública por natureza: a proteção dos dados é feita pelas regras (RLS) da base de dados.
// Se definir as variáveis SUPABASE_URL e SUPABASE_ANON_KEY no GitHub (Settings → Variables), a publicação usa essas.
window.APP_CONFIG = {
  supabaseUrl: 'https://bktluxthiccjezwzjdow.supabase.co',
  // chave pública das notificações (Web Push); a chave privada está no Vault do Supabase
  vapidPublicKey: 'BGJY1KXyFiISfJBUXgCYKrS-idU0cqp31hozGJBlxBG6WDjdJjSYgMcTGa8rrxhjMjtFB6sWGQPZYQNnyG8wWtA',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJrdGx1eHRoaWNjamV6d3pqZG93Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMxMTY1MDcsImV4cCI6MjEwODY5MjUwN30.EPM06G8rmPp5yX_IkgTumCkHDVGoOKudP3FYbVi6LbQ'
};
