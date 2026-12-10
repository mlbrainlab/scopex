# Contributing to Scopex

Thanks for helping build an open lab information system. This page covers how to get set up and what we expect in a pull request.

## Ground rules

- **Never commit real patient data.** Test fixtures, screenshots, sample messages and bug reports must use made-up names, IDs and results. If you need a realistic HL7 or ASTM message, change every identifier and value first.
- **Never commit secrets.** Environment values live in `.env` files, which git ignores. Add new variables to `.env.example` with a placeholder value.
- **Stored field keys are permanent.** Result keys saved in the database must not be renamed, or older records stop matching new ones. Change display labels instead.
- Be respectful; see the [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting set up

See [Development](README.md#development) in the README. Before opening a pull request, run:

```bash
npm run typecheck
npm test
npm run build
```

New files are TypeScript (`.ts`, or `.tsx` for React components). When you change an existing JavaScript file substantially, converting it is welcome but not required.

## Pull requests

- Keep each pull request focused on one change, and describe what it does and how you tested it.
- Add or update tests for behaviour you change. Protocol code (HL7, ASTM, FHIR) needs fixture-based tests.
- New dependencies must have a license compatible with AGPL-3.0 (MIT, ISC, BSD, Apache-2.0 and similar). CI checks this.
- Analyzer drivers: include the analyzer model, firmware version and the interface manual section you worked from, plus anonymized sample traffic as test fixtures.

## Licensing of contributions

By submitting a contribution, you agree that it is licensed under the project's license, the [GNU AGPL v3.0](LICENSE).
