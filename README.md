# Scopex Lab App

## Overview
Scopex is a web application for lab technicians to fill out and submit lab reports. The app includes an admin panel for managing templates and data.

## Features
- Select from various templates for different lab reports
- Upload images with the form
- Admin panel for managing templates and submissions

## Installation
Requires Node.js 22.22 or newer.

1. Clone the repository
2. Install dependencies: `npm install`
3. Start MongoDB locally (the dev server uses `mongodb://localhost:27017/scopex` from `.env.local`)
4. Start the API: `npm run server` (port 4600)
5. Start the web app: `npm run dev` and open `http://localhost:3000` (it proxies `/api` to port 4600)

Other scripts: `npm run build` (outputs to `build/`), `npm test` (Vitest).

## Technologies Used
- React 19, React Router, Chart.js, built with Vite
- Node.js + Express 5
- MongoDB via Mongoose
- Deployed on Vercel (`apis/` become serverless functions)

## Environment Variables
- `MONGO_URI`: MongoDB connection string
- `PORT`: Port number for the local server (default 4600)
- `REACT_APP_API_URL`: allowed CORS origin for the local Express server

On Vercel, set `MONGO_URI` in the project's environment variables; `.env.production` is not committed.
