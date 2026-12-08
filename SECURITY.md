# Security policy

Scopex handles laboratory results, which are sensitive health data. We take security reports seriously.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Include:

- what the problem is and where (file, route or screen),
- steps to reproduce it, using made-up data only,
- the impact you think it has.

We aim to acknowledge reports within a week and will keep you updated until it is fixed. Once a fix is released, we will credit you in the release notes unless you prefer otherwise.

## Supported versions

Scopex has not reached 1.0. Security fixes go into the latest release on the `main` branch only.

## Running Scopex safely

- Keep Scopex behind HTTPS and keep the server, Node.js and MongoDB up to date.
- Use strong, unique values for every secret in your `.env` file and never commit it.
- Restrict network access to MongoDB so only the Scopex server can reach it.
- Back up the database and file storage, and test restoring them.
