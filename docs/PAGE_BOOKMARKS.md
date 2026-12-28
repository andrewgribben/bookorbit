# Page bookmarks (PDF and comics)

A page bookmark names a zero-based page of one PDF or comic file. It is an ordinary `bookmarks` row with `page_index` set and no `cfi` or `position_seconds`. The PDF half is upstream BookOrbit's (`a8958c2e8`, shipped in 3.13) with the same request, response and feature flag; this fork adds CBZ, CBR and CB7 files.

## Feature flags

`GET /api/v1/app-info` lists, in `features`:

- `pdf-page-bookmarks`: page bookmarks on PDF files (same meaning as upstream).
- `comic-page-bookmarks`: page bookmarks on CBZ, CBR and CB7 files too. Only this fork sends it.

## Create

```
POST /api/v1/books/:bookId/bookmarks
{ "page": 4, "bookFileId": 31, "title": "Page 5" }
```

- `page`: integer, `0` to `2147483647`. `bookFileId`: integer, the file the page belongs to. `title`: non-empty, up to 500 characters.
- Send exactly one of `cfi` or `page`. A note is added afterwards with `PATCH`.
- For a comic, `page` must be less than the file's page count. If the server cannot read the archive at that moment, the page is taken on the bounds above alone. PDFs are not checked against a page count (as upstream).
- `201` with the bookmark. A repeat for a page that already has a live bookmark answers `201` with the existing row, unchanged.
- `400`: both or neither of `cfi` and `page`; `page` without `bookFileId`; `page` negative or not an integer; a file of another book; a file that is not PDF, CBZ, CBR or CB7; a comic page past the end.
- `404`: no access to the book or the file.

## List

```
GET /api/v1/books/:bookId/bookmarks?kind=page
GET /api/v1/books/:bookId/bookmarks?kind=page&readerFileId=31
```

Live page bookmarks of the user, in page order, optionally only those of one file. Without `kind=page` the list is the CFI bookmarks only, exactly as before, so older clients never see a page row.

## Response

Every bookmark response, CFI or page, carries:

```
{ "id", "bookId", "cfi", "title", "positionSeconds", "createdAt", "note", "updatedAt",
  "clientId", "origin", "chapterId", "bookFileId", "pageIndex" }
```

A page bookmark has `cfi: null`, `positionSeconds: null` and `pageIndex` set. `bookFileId` becomes `null` if its file is later removed from the library.

## Edit and delete

`PATCH /api/v1/books/:bookId/bookmarks/:id` (`title`, `note`) and `DELETE /api/v1/books/:bookId/bookmarks/:id` (`204`) work on page bookmarks as on CFI ones. Another user's bookmark answers `404`.

## Where page bookmarks do not go

They are never sent to Kobo or KOReader devices (the sync working set is CFI rows only), never shown in the Notebook, and never returned by the default bookmark list the web EPUB reader uses or the audiobook bookmark list. The web PDF and comic readers do not show them yet.
