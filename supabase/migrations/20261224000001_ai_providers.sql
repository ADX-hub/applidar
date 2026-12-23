-- Feedback round 3, part 1: three more AI providers. Only widens the list of allowed names; no row changes.
alter table public.ai_credentials drop constraint ai_credentials_provider_check;
alter table public.ai_credentials add constraint ai_credentials_provider_check
  check (provider in ('groq', 'gemini', 'openrouter', 'mistral', 'anthropic', 'openai'));
