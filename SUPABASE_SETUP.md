# Recycling Hub setup

The app requires Supabase Auth and Postgres for accounts and shared data. There is no local demo or client-side role switch. Users must sign in; recycler tools require project-owner approval.

## Configure Supabase

1. Create a Supabase project.
2. In the Supabase SQL Editor, run every SQL file in `supabase/migrations/` in filename order. This creates the tables and access policies the app requires, and repairs profiles for accounts created before the profile trigger was installed.
3. Copy `.env.example` to `.env.local` and set:
   - `VITE_SUPABASE_URL` to the project's URL.
   - `VITE_SUPABASE_ANON_KEY` to its publishable/anon key.
4. Never put a `service_role` key, database password, or other server secret in the app or `.env.local`.
5. In **Authentication → URL Configuration**, allow the web dev URL `http://127.0.0.1:5173/**`, desktop app URL `http://127.0.0.1:4318/**`, Android callback `com.bedside.recyclinghub://auth/callback`, and your eventual hosted app URL. These are used for email confirmation and password recovery.

The create-account form offers **User** or **Recycler**. Recycler registration collects an organization name, recycler type, service area, and contact phone, and submits an application. Every new profile is created with the `user` role; the submitted account type is only an application request, never authorization. Recycler tools stay unavailable until the project owner approves the application and promotes the profile. Rates are intentionally blank until a recycler enters current rates; do not treat them as guaranteed offers.

To approve an application, sign up the recycler and then run this as the project owner in the SQL Editor:

```sql
update public.profiles
set role = 'recycler'
where id = (
  select id from auth.users where email = 'recycler@example.com'
);

update public.recycler_applications
set status = 'approved', reviewed_at = now()
where user_id = (
  select id from auth.users where email = 'recycler@example.com'
);
```

The applicant can then sign in using **Recycler login**. Pending or rejected applicants receive a status message and cannot access recycler tools. Email confirmation behavior is configured in Supabase Authentication settings; the client does not bypass it.

Row Level Security is enabled for every application table. It restricts user records to their owner and gives recycler permissions through the protected profile role. Do not disable RLS.

## Run and package

```powershell
npm install
npm run dev
```

Open the printed local URL in Edge or Chrome. Use the browser's **Install app** action to add the PWA to this laptop.

Build the Windows desktop installer after configuring `.env.local`:

```powershell
npm run dist:win
```

The NSIS installer is written to `release/`. The public anon/publishable key is included in the client build by design; RLS is the security boundary. The service-role key must never be used here.

## Supabase Edge Function hosting

The production web build can be served by the `community-recycle` Edge Function:

```powershell
npm install
npm run build
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase functions deploy community-recycle --no-verify-jwt --use-api
```

Open `https://<project-ref>.supabase.co/functions/v1/community-recycle/`. Add that URL and `https://<project-ref>.supabase.co/functions/v1/community-recycle/*` to Supabase Authentication redirect URLs so email confirmation and password recovery return to the app.

Deploying requires a Supabase access token with Edge Function write permission. The Edge Function serves only the compiled public app assets; never deploy a `service_role` key or database password.

## Android app

Install Android Studio with its Android SDK and bundled Java Development Kit, then sync the web app into the native project:

```powershell
npm install
npm run android:sync
```

Open the native project in Android Studio with `npm run android:open`. To create a debug APK with the Android SDK and Java installed, run `npm run android:apk`; the APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. To install and launch on a connected Android device or emulator, run `npm run android:run`.

The Android app uses the `com.bedside.recyclinghub://auth/callback` deep link for email confirmation and password recovery. Add that exact URL to Supabase **Authentication → URL Configuration → Redirect URLs**. The app requests Android location permission only when the user chooses to share their location.
