# Ink annotations

Pencil drawings from Reactor (iOS). An ink annotation is an ordinary `annotations` row with `style = 'ink'`, so ownership, sync versions, soft delete and the per-user scope work exactly as for highlights. The drawing bytes are not in the database: they are files in a hidden folder beside the book, written and read only through the API below.

## Where the files live

- Folder book (`books.folder_path` is a directory): `<book folder>/.bookorbit-ink/<userId>/<annotationId>.<ext>`
- Loose single-file book (`books.folder_path` is the file itself, as in a `book_per_file` library or a root-level file): `<folder holding the file>/.bookorbit-ink/book-<bookId>/<userId>/<annotationId>.<ext>`

`ext` is `pkdrawing` (the raw `PKDrawing` bytes the client sent) and, when the client sends one, `svg`. Paths are built from ids and the stored folder path only. The folder starts with a dot, so the scanner walker and the file watcher skip it.

Anyone with direct access to the library share (SMB, NFS, Syncthing, another app) can read every user's ink. Only the API checks ownership.

## Creating the row

`POST /api/v1/books/:bookId/annotations` as today, with `style: "ink"`. `text` may be empty and is stored as `''` whatever is sent. Position is `cfi` (EPUB) or `pdf` + `bookFileId` (PDF), exactly as for a highlight.

Before the row is created the server checks the library folder can be written. If not: `409` with `errorCode: "INK_STORAGE_UNWRITABLE"`, and no row is created.

A demo-restricted account gets `403` and no row.

An ink annotation cannot be restyled: `PATCH` with `style` on it answers `400`. `note` and `color` can change.

## Listing

Ink rows are left out of every list by default (reader list, paged book list, hub, notebook, dashboard, exports). Ask for them with `includeInk=true`:

```
GET /api/v1/books/:bookId/annotations?includeInk=true
GET /api/v1/books/:bookId/annotations?page=1&pageSize=100&includeInk=true
```

Each ink item has `style: "ink"` and `text: ""`. Use `version` / `updatedAt` to see that a drawing changed.

## Ink routes

All three: the caller must have access to the book, and the annotation must be the caller's own, not trashed, with `style = 'ink'`. Otherwise `404` (a book the caller cannot see is also `404`). Demo-restricted accounts get `403` on `PUT` and `DELETE`.

### `PUT /api/v1/books/:bookId/annotations/:annotationId/ink`

`multipart/form-data` with file parts:

| part        | required | content                                    |
| ----------- | -------- | ------------------------------------------ |
| `pkdrawing` | yes      | raw `PKDrawing.dataRepresentation()` bytes |
| `svg`       | no       | an SVG rendering for the web               |

Each part at most 1 MB (1,048,576 bytes). A `PUT` replaces the whole drawing: sending no `svg` deletes a stored one. Each file is written to a temp file and renamed into place.

| status | when                                                                                                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`  | saved. Body is the annotation (same shape as `POST`), with `version` bumped                                                                                                                       |
| `400`  | not multipart, no `pkdrawing` part, or a part with another name                                                                                                                                   |
| `404`  | see above                                                                                                                                                                                         |
| `409`  | `errorCode: "INK_STORAGE_UNWRITABLE"`: the library folder is read-only, full or missing. If the annotation had no drawing yet, the server has trashed the row (so it shows up as deleted in sync) |
| `413`  | a part is over 1 MB                                                                                                                                                                               |

### `GET /api/v1/books/:bookId/annotations/:annotationId/ink[?format=pkdrawing|svg]`

`format` defaults to `pkdrawing`.

| status | when                                                                                                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `200`  | the bytes. `Content-Type: application/octet-stream` for `pkdrawing`, `image/svg+xml; charset=utf-8` for `svg` (served with a sandboxing `Content-Security-Policy`). `Cache-Control: private, no-cache` |
| `400`  | unknown `format`                                                                                                                                                                                       |
| `404`  | see above, or no file of that format is stored                                                                                                                                                         |

### `DELETE /api/v1/books/:bookId/annotations/:annotationId/ink`

Deletes the drawing files and keeps the row. `204`, or `404` as above. Deleting the annotation itself (`DELETE /api/v1/books/:bookId/annotations/:annotationId`) also deletes its files.

## Lifecycle

- Annotation deleted through the book route: files deleted. Trashed or purged through the hub, KOReader or Readwise: the next maintenance sweep deletes them.
- Book moved (Move to library) or renamed by file naming rules: the ink folder moves with it. A rename that merges the book into another book's folder deletes the merged book's ink, as its annotations are deleted with it.
- Book deleted: its ink folder is deleted.
- User deleted: that user's folder is deleted in every book they inked.
- Maintenance, Missing Resources sweep: deletes ink files whose row is gone or trashed, temp files older than an hour, and `book-<id>` folders of loose books that no longer exist (found beside loose books still in the library).
- KOReader and Kobo never receive ink rows; readers that do not ask with `includeInk=true` never see them.

Not handled: a library removed from BookOrbit, a book whose folder is moved outside BookOrbit, and books cleaned up as missing leave their ink folder on disk.

## Migration 0148

`0148_annotation_ink_style` only widens `annotations_style_chk` to allow `ink`. Reverting it puts the old check back, which fails while any `style = 'ink'` row exists. Before a revert, delete the ink rows (`delete from annotations where style = 'ink'`) and their `.bookorbit-ink` folders.
