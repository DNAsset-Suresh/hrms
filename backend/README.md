# hrml-Backend

DNAsset HRMS API service: Express + TypeScript + MongoDB (Mongoose).

## Getting Started

### 1. Installation

```bash
npm install
```

### 2. Configuration

Copy `.env.example` to `.env` and fill in the required environment variables:
- `MONGODB_URI`: MongoDB connection string
- `MONGODB_DB`: Database name (e.g. `dnasset_hrms`)
- `SESSION_SECRET`: Random secret string (32+ characters)
- `PORT`: Port number (default `5000`)
- `APP_ORIGIN`: Allowed client origin (e.g. `http://localhost:5173`)
- `GPS_MAX_ACCURACY_METERS`: Accuracy threshold in metres above which punches are flagged for HR review (default `150`)
- `GPS_HARD_MAX_ACCURACY_METERS`: Maximum accepted GPS accuracy in metres before rejecting a reading (default `1000`)

### 3. Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts server with file watching via `tsx watch` |
| `npm run start` | Starts server in production mode |
| `npm run typecheck` | Runs TypeScript type checking |
| `npm run build` | Compiles / validates TypeScript source |
| `npm run test` | Runs test suite using Vitest |
| `npm run db:check` | Verifies MongoDB connectivity and replica set |
| `npm run db:indexes` | Creates required MongoDB indexes |
| `npm run bootstrap:admin` | Creates initial HR administrator account |
| `npm run seed:dev` | Seeds development data (requires dev database) |
