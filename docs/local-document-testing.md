# Local PDF source testing

1. Create `local-documents` at the repository root. This folder is ignored by Git.
2. In the root `.env`, set `NODE_ENV=development` and
   `LOCAL_DOCUMENT_API_ENABLED=true`, and `HOST=127.0.0.1`. Optional settings:
   `LOCAL_DOCUMENT_DIR=./local-documents`, `MAX_DOCUMENT_SIZE_MB=10`.
3. Run `npm run dev:api` on the host. The containerized API intentionally
   keeps the local endpoints disabled.
4. Check `GET http://127.0.0.1:3000/api/v1/documents/run-123/status`.
   Expect `PENDING`.
5. Write the PDF to `local-documents/run-123.pdf.tmp`. Close the file, then
   rename it to `run-123.pdf` within the same directory.
6. Repeat the status request (`READY`), then request
   `GET http://127.0.0.1:3000/api/v1/documents/run-123/content` to download.

The endpoints are off by default and unavailable in production. There is no
authentication on this local-only development interface. Do not expose it on a
shared or public network. Use only trusted directories and test documents.

Responses: status 200 `PENDING`/`READY`; content 200 PDF bytes or 202 JSON with
`Retry-After`; 400 invalid ID; 413 oversized file; 422 invalid PDF header;
500 unsafe/unreadable file; 503 when four downloads are already in progress.
A valid PDF header is not proof that a PDF is structurally valid.
