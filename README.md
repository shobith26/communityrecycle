# cmd

## Recycling Hub

Recycling Hub is a Vite web app with Supabase authentication and shared Postgres storage. Recycler access requires project-owner approval.

## Run locally

1. Install Node.js.
2. Copy `.env.example` to `.env.local` and set the Supabase project URL and publishable/anon key.
3. Follow [SUPABASE_SETUP.md](./SUPABASE_SETUP.md) to configure Supabase and apply migrations.
4. Run `npm install` and `npm run dev`.

Build for production with `npm run build`.

Never put a Supabase service-role key or database password in the client app.
