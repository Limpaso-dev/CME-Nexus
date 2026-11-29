# CME Nexus

Continuous Medical Education platform for healthcare practitioners in Kenya.

| Part | Stack | Hosting |
| --- | --- | --- |
| `frontend/` | React 19, Vite, Tailwind CSS | Vercel |
| `backend/` | Node.js, Express 5, Prisma | Docker image (host to be chosen) |
| Database | PostgreSQL 16 | Docker locally; managed PostgreSQL in production |
| Files | Cloudinary | Cloudinary |

## Run it locally

You need Node.js 24 (or 22.18+) and Docker Desktop.

1. Create `backend/.env` from `backend/.env.example` and set `JWT_SECRET` (plus the Cloudinary keys if you will upload files).
2. Start PostgreSQL and the API:

   ```bash
   docker compose up -d --build
   ```

   The API listens on http://localhost:5000/api and applies database migrations when it starts.
   To run the API on your machine instead (with auto-reload), start only the database:

   ```bash
   docker compose up -d db
   cd backend
   npm install
   npm run db:deploy
   npm run dev
   ```

3. Start the frontend:

   ```bash
   cd frontend
   npm install
   npm run dev
   ```

   It opens on http://localhost:5173 and talks to http://localhost:5000/api by default (`VITE_API_URL`).

4. Make yourself an admin: register in the app, then run
   `npm run db:make-admin -- you@example.com` in `backend/`
   (or `docker compose exec api node scripts/make-admin.js you@example.com`). Log in again afterwards.

Stop everything with `docker compose stop`. Data stays in the `pgdata` volume; `docker compose down -v` deletes it.

## Database

- The schema lives in `backend/prisma/schema.prisma`; migrations are in `backend/prisma/migrations` and are committed.
- To change the schema, edit `schema.prisma`, then run `npm run db:migrate -- --name describe-the-change` in `backend/`.
- To apply migrations elsewhere, run `npm run db:deploy`. The Docker image does this on start unless `MIGRATE_ON_START=false`.
- To browse the data, run `npm run db:studio`.

The API still returns the JSON shapes the frontend expects from the MongoDB era (`_id` fields, nested objects for creators, content and authors). See `backend/src/utils/serializers.js`.

## Moving the data from MongoDB (one time)

The copy reads MongoDB and never changes it. It keeps every ID, password hash and certificate code, so existing logins, content links and certificate QR codes keep working. Keep `JWT_SECRET` the same so signed-in users stay signed in.

1. Point `DATABASE_URL` at the target PostgreSQL database and run `npm run db:deploy` in `backend/`.
2. Put the MongoDB connection string in `MONGO_URI` (in `backend/.env` or the shell).
3. Preview: `npm run migrate:mongo -- --dry-run`. Read the report, including any records it will skip and why.
4. Copy: `npm run migrate:mongo`. Everything is written in one transaction, then row counts are checked.

The script refuses to write into a database that already has data. Add `--reset-target` to empty the PostgreSQL tables first, for example when repeating a rehearsal.

## Checks

- API end-to-end: `npm run test:smoke` in `backend/` (default `API_URL` is http://localhost:5000/api). It creates and then deletes its own test users and content, so run it against local or staging databases only, with `DATABASE_URL` set to the same database.
- Frontend: `npm run build` and `npm run lint` in `frontend/`.

## Deployment notes

- Frontend: Vercel, with `VITE_API_URL` set to the API's public URL plus `/api`.
- API: build `backend/Dockerfile` on any Docker host and set `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL` and the `CLOUDINARY_*` variables. The hosting choice is still open; `render.yaml` describes the previous non-Docker Render setup and needs updating once a host is chosen.
- Certificate PDFs are written to `/app/certificates` inside the container. Without persistent storage they are lost on each redeploy.
