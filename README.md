# CampusSpace

CampusSpace is the foundation for a web-based campus resource management and booking system. It uses HTML, CSS, and vanilla JavaScript in the browser, with Node.js, Express, and JSON files for the backend.

## Architecture

```text
frontend/                 Static welcome page and separate portal entry pages
  css/                    Shared styles
  js/                     Browser-side vanilla JavaScript
backend/
  config/                 Centralized server and filesystem paths
  controllers/            HTTP request handlers
  database/data/          JSON persistence files (created as features are added)
  middleware/             Not-found and centralized error handling
  routes/                 Versionable API route modules
  services/               File-storage and domain logic
  utils/                  Shared backend utilities
  app.js                  Express middleware and route composition
  server.js               HTTP server entry point
```

The Express application serves the static frontend and exposes JSON endpoints under `/api`. The student portal uses the authenticated student role to read faculty, timetable, classroom, lab, announcement, and student-specific notification/request records from the JSON data store. Students can view faculty profiles and timetables but cannot edit them. Lab access requests are stored with the signed-in student's account ID.

The classroom finder checks `classrooms.json`, `timetable.json`, `classroom_reservations.json`, and `classroom_maintenance.json` for each search. Searching never reserves a room; a student must explicitly choose **Reserve this room**, and the backend rechecks availability before saving the reservation.

The teacher finder reads faculty, department, subject, and timetable records from their JSON files, plus `teacher_availability.json` for explicit confirmations. Timetable gaps are reported as free from classes, not as confirmed availability; a teacher is marked available only when a matching availability record confirms the requested interval. Optional `workingHours` on a teacher record can define the hours in which availability may be confirmed.

## Requirements

- Node.js 18 or newer
- npm

## Setup

```sh
npm install
npm run dev
```

For a normal start without the development watcher:

```sh
npm start
```

To run the automated tests:

```sh
npm test
```

To initialize default data files and the administrative account:

```sh
npm run init-db
```

To create or reset a local admin account password securely:

```sh
node backend/reset-admin-password.js <admin_email> <new_password>
# Or using environment variables:
ADMIN_EMAIL=admin@campusspace.local ADMIN_PASSWORD=YourSecurePassword node backend/reset-admin-password.js
```

The application listens on `http://localhost:3000` by default. Environment variables can be configured in `.env` (see `.env.example`). Set the `PORT` environment variable to use a different port.

### Cloudflare Workers & D1 Deployment

CampusSpace runs natively on Cloudflare Workers using `backend/worker.js` (`cloudflare:node` `handleAsNodeRequest`), Workers Static Assets (`./frontend-dist`), a native D1 database binding (`env.DB`), and a 15-minute Cron Trigger for automated no-show sweeps (`wrangler.jsonc`).

1. Authenticate Wrangler and create your D1 database:
   ```sh
   npx wrangler login
   npx wrangler d1 create campusspace-db
   ```
   Copy the returned `database_id` into `d1_databases[0].database_id` in `wrangler.jsonc`.
2. Apply the SQLite schema to D1 and seed initial data:
   ```sh
   npm run cf:d1:schema:remote
   npm run cf:d1:seed:sql
   npx wrangler d1 execute campusspace-db --remote --file=.wrangler/d1-seed.sql
   ```
   (Alternatively, upload via D1 HTTP API with `CLOUDFLARE_ACCOUNT_ID=<account_id> CLOUDFLARE_D1_DATABASE_ID=<database_id> CLOUDFLARE_API_TOKEN=<api_token> npm run cloudflare:migrate`.)
3. Set required Worker secrets:
   ```sh
   npx wrangler secret put JWT_SECRET
   npx wrangler secret put CRON_SECRET
   ```
4. Test locally or deploy:
   ```sh
   npm run cf:d1:schema:local
   npm run cf:dev
   npm run cf:deploy
   ```

## Active Backend Setup

- **Server Entry Point**: `backend/server.js` (ES Modules) serves the static frontend from `frontend/` (or built `frontend-dist/`) and provides API endpoints under `/api`.
- **Database Engine**: `backend/db.js` provides atomic, serial, queued read/write operations for local JSON files stored in `backend/data/`, or persistent Cloudflare D1 storage (`collections` or `relational` mode) via `backend/cloudflare-d1-schema.sql` and `npm run cloudflare:migrate`.
- **Authentication**: JWT stored in an HTTP-only cookie (`token`) or provided via `Authorization: Bearer <token>` header, with role-based access control (`admin`, `student`, `teacher`).
- **Live Notifications**: Authenticated Server-Sent Events deliver notifications and campus status changes to connected portals. When persistent SSE connections are unavailable, clients poll the event version and refresh their role-scoped notification inbox.

## Verify

- Visit `http://localhost:3000` to access the welcome page and choose the Admin / Teacher or Student portal.
- Visit `http://localhost:3000/api/health` to verify the JSON API health status (`{"status":"ok","service":"CampusSpace API"}`).
- Run `npm test` to execute automated test suites.
- Open the Student portal and sign in with a student account (`student@campusspace.local`).
- Open the Admin portal and sign in with an admin account (`admin@campusspace.local`).
