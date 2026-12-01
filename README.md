# Albert
SRCA

Run `npm start` and open `http://localhost:8080/impact` to view the impact map.
Public pages use the shared header and footer in `views/`.

Open `http://localhost:8080/accountability` for the Accountability page.
For a direct file preview, open `public/accountability.html`. Its site
navigation uses the local server. After editing `views/accountability.html`
or the shared layout, refresh the preview with `node server.js --export-accountability`.

The map reads `GET /api/impact-locations`. To connect AWS, update the provider
in `impact-locations.js` to query published records on the server and return
`{ demo: false, locations: [...] }`. Keep each record's `id`, `type` (`project`
or `business`), `name`, `place`, numeric WGS84 `latitude` and `longitude`,
`description`, and optional `photo` with `url` and `alt`. Keep database
credentials on the server and use publication-approved photos.

The coastline is bundled locally. It uses Natural Earth geometry from the
Highsoft Solomon Islands map dataset in scaled UTM zone 57S coordinates.
