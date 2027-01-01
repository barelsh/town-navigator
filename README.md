# town-navigator

## purpose
Make demo web app that can navigate through a town.



### tech
using three.js for rendering the 3D navigator.
geojson input file to generate based on a real imported data.

- client: TypeScript + three.js, bundled with Vite
- server: TypeScript on Node (24+) with Fastify, serves the town data and the built client
- npm workspaces: `client`, `server`, `shared` (types used by both)

### structure
```
client/src/
  main.ts     loads the town, wires the modules, runs the frame loop
  api/        calls to the server
  scene/      renderer, camera, lights, ground and its textures
  town/       roads, buildings, street labels, collision, tileManager (loads and disposes tiles around the car)
  car/        car model and driving
  camera/     chase and top-down camera
  hud/        compass, speed, current street
server/src/
  app.ts      Fastify app
  routes/     HTTP endpoints
  services/   data access
  routing/    road graph, snapping, A* route search and maneuvers
shared/src/   types shared by client and server
data/         input files and scripts
```

### commands
- `npm install` - install everything
- `npm run normalize -- raw_min_tidhar2.geojson` - generate the town file the app loads
- `npm run normalize -- raw_rosh_haayin.osm.json rosh_haayin` - normalize a raw OSM export; the optional second argument sets the town id of the output
- `npm run dem -- rosh_haayin` - download the ground elevation tiles (FABDEM) the town needs into `data/dem/`, about 28 MB for Rosh HaAyin. Run it before `npm run tile` to give the tiles heights; files already there are skipped
- `npm run survey -- rosh_haayin` - download the municipality's ground survey points into `data/survey/` (about 150,000 points, 4 MB as CSV). Only Rosh HaAyin has a survey configured. Run it before `npm run tile`, which then corrects the FABDEM heights with it
- `npm run tile -- rosh_haayin` - split a normalized town into 500 m tiles for streaming. An optional second argument sets the tile size in meters
- `npm run dev` - run server and client with auto-reload, open http://localhost:5173
- `npm run build` then `npm start` - run the built app, open http://localhost:3000
- `npm run typecheck` - check types in all packages
- `npm test` - run the unit tests (`client/src/**/*.test.ts`, `server/src/**/*.test.ts` and `data/scripts/*.test.js`, e.g. the road graph, routing and clipping) with Node's built-in test runner

### controls
- `W` / `↑` accelerate, `S` / `↓` brake and reverse, `A` `D` / `←` `→` steer
- `C` switch camera, click a building for details
- `P` settings, `V` building view, `G` ground (Detailed or Plain), `H` heights (terrain on or off), `M` performance panel, `F` favorites, `N` navigation (see below), `B` tile map, `R` stick to roads, `?` the Keys panel, which lists every shortcut
- The Navigate, Town tiles, Favorites, Settings and Keys panels dock to the right edge above their five buttons. Esc, `×` or a click on the road closes one. Speed, speed limit and the Stick to roads button sit at the bottom left
- `R` stick to roads: the car stays on its road and `W` / `S` only set the speed (see below)
- `L` (development only) save the debug log, see below
- With the performance panel on (`M`), a road graph overlay draws on the nearby roads: an orange ring per junction zone (red for dead ends), a disc per junction and a tick per exit, green if you can drive out on it and gray if it is one-way in. Close junctions, such as roundabouts and dual-carriageway crossings, share one zone.
- `B` tile map: a north-up map of the town's tile grid showing which tiles are loaded, loading, failed or not loaded, the 3 x 3 around the car and the car's heading. Driving input pauses while it is open.

### debug log
In development (`npm run dev`) the client keeps a flight recorder: the last ~100 s of frames and the events around them. It is for chasing frame-rate drops and flicker. Press `L` right after it happens and it is written to `logs/debug-<time>.json` (git-ignored) through the dev server, or downloaded if the server doesn't answer. A toast shows the file name.
- one row per frame (`fields` names the columns): the time between frames, milliseconds spent in tiles, car, camera, HUD and render, the car's position, heading, speed and held keys, the road lock's insides (mode, zone, track segment, snap offset, candidate exit), the camera's position and distance to the car, draw calls, triangles, geometries and the JS heap
- events: zone captures and exits with their distances, road graph and overlay rebuilds with their time, tile changes, key presses, dialogs, settings saves, tab visibility and focus, window resizes, slow frames and page errors
- recording allocates nothing per frame, and none of it is in the production build

### stick to roads
- Press `R`, or tick Stick to roads under Driving in the settings (`P`). It is saved in the browser. The Stick to roads button beside the speed limit, at the bottom left, turns it on and off and reads `On` or `Off`. Between junctions `A` `D` don't steer: they choose the next turn (see below).
- Turning it on, and every teleport (a new starting point, Go to on a favorite), snaps the car to the nearest drivable road, facing the way it already faced. Without a road nearby it stays off.
- The car keeps to the right-hand lane of two-way roads (1.75 m right of the center line at most) and drives on the center line of one-way roads. It rounds corners over 4 m on each side and brakes for sharp ones (a 90° corner is taken at about 23 km/h); bends that can be taken at 50 km/h or more don't slow it.
- Junctions, roundabouts and dead ends are zones (the ring drawn by the overlay with `M`). A locked car enters a zone only if its own road runs into it, about 0.3 s of speed before the zone's edge. Inside, the car is free again and collision applies, and the button reads `Free`, in solid navy: it steers itself onto the exit chosen as below, or you steer by holding `A` `D`. When the car leaves the zone it locks onto the legal exit closest to its direction of travel, merging onto the lane over about a second. The overlay brightens the exit it would take. One-way-in branches never count as exits.
- A zone with no legal exit within 100 degrees of the direction of travel holds the car at its edge. This is how dead ends work: stop, back up and steer around, and drive out the way you came. Reversing works the same way, matched by the direction of travel, so reversing into a T-junction and steering backs out onto the side road.
- Where a town has no junction data (whole-town mode, tiles written before the junctions were added) there are no zones: the car takes the road closest to straight ahead at a junction and stops at a dead end. Choosing the turn ahead of a junction needs the zones, so it only works where there is junction data.
- Choosing the turn: tap `A` (left) or `D` (right) before a junction to queue a turn for the next one. A big chip at the top edge of the window names it, on the side of the turn: `◀ Next left` left of the center, `Next right ▶` right of it. A magenta arrow with a flowing white core is drawn on the road from the car's lane at the zone's edge to the lane of the exit it will take. Tap the other key to cancel. Where the road forks with no such turn on that side (a slip road leaves a main road at only a few degrees), the queued turn takes the branch furthest to that side of the one straight on, slowing only if its bend needs it. The arrow shows from 120 m before a zone, for a turn of more than 30 degrees or a fork's other branch. With no turn queued the car takes the exit closest to straight, or the smallest turn when there is none. A turn with no exit on that side stays queued for the next junction. Reversing ignores it.
- Inside the zone the car steers itself onto the target exit and slows to 25 km/h, braking at 6 m/s² from the braking distance before the zone. A zone that follows within 40 m of the exit it just left keeps the 25 km/h cap through the gap. A quick tap (under 250 ms) of `A` or `D` inside the zone moves the target one exit to that side, so in a roundabout you tap until the arrow points where you want. Holding a key longer than that steers by hand, as before, and hides the arrow; 0.4 s after you let go, the car heads for the exit it now points at. The arrow is the route, and auto-steer drives exactly it (it steers toward a point a few meters ahead on the arrow). Through a single junction it is a smooth curve from the entry lane to the exit lane. Through a zone of several junctions, a roundabout or a dual-carriageway crossing, it follows the real roads between them in their direction of travel, so a roundabout is driven around its ring and a left turn there goes the long way around.
- U-turn at a dead end: tap `A` or `D` before a dead end and the arrow draws a U, in the lane you drive in and out along the lane of the road coming back. The car goes through it at 20 km/h with a harder steering lock than the keys give, and leaves the way it came. With no turn queued the car stops at the dead end, as before.
- Building collision is skipped while it is on, since the road decides where the car can be. Turning it off hands steering and collision back.

### ground
- The ground is dry earth: a warm tan texture with pebbles and a few cracks, and soft light and dark patches computed in the ground shader. It is a 2-triangle plane.
- With the **Ground** setting on Detailed (the default, under Buildings in the settings dialog `P`), each tile's surface areas (`@surface`, see data) are drawn flat on top of the earth in their own color: grass (parks, gardens) `#6fae4f`, pitch `#4e9e3e`, forest floor `#5b7d3a`, scrub `#8c8a52`, meadow `#b0a865`, farmland `#a39a62`, orchard soil `#9c8a5e`, cemetery `#8f9a83`, parking `#73777c`, running track `#b5553f`, playground `#d9b98a`, paved `#bab6ad`, construction `#a07a50`, quarry `#d2c6a8`. Plain draws only the earth. The choice is saved in the browser and applies on Save without reloading the town; an unknown stored value counts as Detailed.
- Surfaces draw in a fixed order (their rank, `client/src/town/surfaceStyles.ts`) instead of at stacked heights, with depth writes off, so they never flicker against the earth, each other or roads, at any camera height. A higher rank paints over a lower one (a pitch over its park, parking over both). Roads, buildings and the car draw after every ground layer with normal depth. A tile builds one mesh per rank and texture family it uses, typically 3 to 6 draw calls. Surfaces are flat: they never block the car, the camera or a click.
- **Heights** (checkbox in the Ground section of the settings dialog, or the `H` key; off by default, saved in the browser) replaces the flat earth with a terrain mesh per tile, built from the tile's `heights` grid (50 × 50 cells of 10 m, `client/src/scene/terrain.ts`). Turning it on or off rebuilds the loaded tiles at once, without a reload, and the car keeps its x/z and heading. World `y = height above sea level − index.heights.min`, so the town's lowest point is 0; the flat earth plane drops to `y = -0.5` under the terrain. A shared `heightAt(x, z)` (`client/src/scene/heightField.ts`) interpolates on the same two triangles per cell the mesh draws, returns 0 when Heights is off or no tile with heights is loaded, and the car rides on it. The checkbox is disabled when the tiles have no heights (run `npm run dem`, then `npm run tile`) and in whole-town mode. With Heights on, surfaces and water lie on the terrain: each surface triangle is cut along the terrain's own 10 m cells and their south-west to north-east diagonals (`client/src/town/drape.ts`), so every piece sits inside one ground triangle, its corners lifted with `heightAt` and shaded with `normalAt`. They keep their draw order and draw without depth writes, with a polygon offset (`GROUND_POLYGON_OFFSET`) so they win against the terrain under them and are hidden by hills in front. Around (0, 0) in Rosh HaAyin that is about 45 k triangles of surfaces (837 flat) and 10 k of water and banks (2.2 k flat) in the 3 × 3 tiles; draw calls don't change. Roads, center lines and street labels follow the terrain too: each road quad is cut to the terrain's cells like a surface, the round joints and the center line dashes are lifted per vertex where the ground under them is even and cut to the terrain's cells like the road where it isn't, and street labels are always cut, so no part of a name ends up under the road. **Bridges and tunnels** run on a straight grade instead: the tiler (`npm run tile`, with the DEM present) stamps `@grade` on every piece of a bridge or tunnel chain (`data/scripts/grade.js`, printed as `Graded: N chains (B bridges, T tunnels), F branching fallbacks`), the ground heights at the chain's two ends, and the client draws the deck straight between them, sampled every 10 m and never lower than the ground, with a 0.8 m thick deck. Bridges that branch or join each other along the way, as in an interchange, are solved together (`N networks of joined bridges` in the log): every joint gets one height, held up by the ends that do reach the ground, main roads keep their line and ramps bend to them, and decks that overlap beside a joint are level there. `@grade` then also lists the joints on the piece. Tunnels are described below. The on-road overlays (the junction overlay, the turn arrows and the route line) are lifted onto the road, or the deck, under each point. `tiles.surfaceAt(x, z, nearY?)` gives the drivable height at a point: the ground, or, with `nearY`, the bridge or tunnel deck closest to that height. Roads under a bridge stay on the ground. Until the follow-up tickets, buildings and trees keep their flat heights, so with Heights on they sit under or float over the terrain. Re-run `npm run tile -- <town>` to get `@grade` on tiles written before this.
- **Tunnels** (`client/src/town/tunnels.ts`, Heights on): every tunnel piece with `@grade` becomes a bore. Its deck dips toward the depth the bore needs under the bare ground (6.3 m for service roads and wider, 3.8 m for paths and tracks), at most 10% down from either portal and never above the straight grade. A path's tunnel under a drawn road or path is lowered by the tiler until its roof fits under it (see Bridge separation), so the way on top stays level. Where the ground is still lower than the bore's roof, an earth cover makes up the rest: the roof's height over the box, then a skirt falling 1 m per 1.5 m, at most 9 m out. The cover is part of `heightAt` (`groundAt` is the bare terrain), so roads, surfaces, trees and the car go over the mound; the terrain and everything draped on it are cut to 2.5 m cells there (1.25 m over a path's tunnel), and along the portals. A road tunnel whose two approach roads are in its tile also gets a graded ramp in front of each portal: 25 m of road on one even grade with the straight line through the tunnel, level across at the portal, between retaining walls that hold back the ground and the earth of a tunnel beside it. A concrete headwall with an arched mouth stands at each end of the chain. Inside are walls, walkways, an arch and, for roads, two light strips. A path that runs inside a road's bore is not drawn. The chase camera stays 0.8 m under the arch, easing down over the last 20 m in front of a portal; from the top-down view the ground hides the tunnel, and the car in it. A tile whose tunnel overhangs a loaded neighbour has that neighbour rebuilt.
- **Passages** (`client/src/town/passages.ts`, Heights on or off): a tunnel with at least 60% of its length under one building is not a tunnel but an opening through that building. The tiler stamps `@passage` on the way and the building (`data/scripts/passages.js`, logged as `Passages: N (ids)`), and the way is then an ordinary road on the ground: no bore, mound or ramp. The building is a plain block with the opening cut through it, 0.5 m wider than the road on each side (never closer than 0.3 m to the outer wall), 4 m high for a road and 2.5 m for a path, with a concrete floor, a ceiling and light strips. A building over a road grows to at least 7 m, over a path to 3 m. The car drives through and hits the walls, and the chase camera stays 0.8 m under the ceiling, easing down over the last 20 m. A courtyard building, or a way that doesn't go in once and out once, keeps the tunnel and is logged. Re-run `npm run tile -- <town>` to get `@passage`.
- **Bridge separation and fences** (Heights on): the tiler (`data/scripts/earthworks.js`) finds every place a bridge crosses a lower road, path or stream without enough room: 5.8 m over roads, 3.8 m over paths, 2.3 m over streams, each with the 0.8 m deck. Over a road, half of the shortfall lifts the bridge and half lowers the road; over a path or a stream, all of it lowers that. Full height over the crossing, then 6% ramps along every connected way; a path stays within 35% of the roads it joins. A path tunnel too shallow for what runs over it goes down by just the missing depth, checked across the full width of every way on top, and the paths that lead into it ramp down at 12%, or steeper where a road joins them sooner; the tiler logs `Underpasses: N lowered`. Where another path runs across a tunnel's entrance, the entrance moves inward so that path keeps its width (`Portal moved in: <id>@open0`). Bridge pieces get `@lift` (meters up along the piece), and each tile lists the `earthworks` that touch it: fills and cuts with the ground height baked in, so tiles agree without their neighbours. They are part of `heightAt` (1.25 m cells, 1:1.5 slopes, `client/src/scene/earthworks.ts`). A cutting stops at a tunnel's entrance, with the earth closing around the headwall. A fill stops in a vertical face at a bridge's end, holds its road up beside a cutting, and turns level across over the last 10 m. Decks have an underside, piers at most 25 m apart where the ways below leave room, abutments and holding walls (`client/src/town/bridgeParts.ts`). Every deck has parapets with railings, and a drivable road has a guardrail where the ground beside it is more than 1 m lower 2 m out, or 1.5 m lower 3.5 m out; both open where another road joins (`client/src/town/fences.ts`). In free steering, fences stop the car on their own level only, and the chase camera stays 0.8 m under a deck. Run `npm run tile -- <town>` again after updating.

### water
- With Ground on Detailed, lakes, ponds and pools (`@surface` `water` and `pool`) are drawn as shimmering water: a blue Phong material with a sun glint and a slow ripple (about 1 m/s, ±6% brightness) computed in the shader from the world position. A lake or pond has a 1.2 m dark shore band around its outer edge. A pool is pool blue with no shore.
- Every waterway line is a ribbon of water over a green vegetation band 2.5 m wider on each side: `river` 8 m, `canal` 4 m, `stream` 3 m, `drain` 1.5 m, `ditch` 1.2 m, or the numeric `width` tag (0.5 to 30 m). `intermittent` and `seasonal` don't change the look, so the wadis show water too. A waterway with `tunnel` (a culvert) or a negative `layer` is not drawn.
- Water follows the same draw order as the surfaces (banks rank 5, water 6, pools 7, roads and buildings after), so it never flickers, a stream that crosses a road passes under it, and the green bank stays visible through parks and forests. A tile builds at most 4 water meshes (banks, shore, water, pool). One time uniform, set once per frame, drives the shimmer for all of them.
- Ground: Plain hides the water with the surfaces. The car can drive onto water; there is no water physics.

### trees
- With Ground on Detailed, trees grow in the surfaces that suit them, from six low-poly models of 20 to 38 triangles each (`client/src/town/treeModels.ts`): broadleaf, pine, cypress, palm, olive and bush, with a brown trunk and a green crown. Each tree gets a random turn, a scale in the model's range and a ±15% shade, so a forest doesn't look stamped.
- OSM maps few trees, so most are scattered from a seed. Candidates sit on a jittered grid anchored at the world origin, and each cell's random numbers come from the feature's id and the cell, so the same tree grows in the same spot after a reload, a teleport, in whole-town mode, and for a forest cut across tiles (no seam at a tile border).
- Where: forests 1 per 40 m² (pine 60%, broadleaf 30%, cypress 10%); parks and gardens 1 per 150 m² (broadleaf, palm, pine, cypress); scrub 1 per 120 m² (bush, broadleaf); orchards on a 6 m grid (olive); cemeteries 1 per 200 m² (cypress); meadows 1 per 1,500 m² (bush). Plain lawns, dog parks, pitches, tracks, playgrounds, parking, paved areas and water get none. A mapped `natural=tree` point gets a broadleaf exactly there, and a `natural=tree_row` line one every 8 m.
- Clearance: none within a road's half width + 2 m, inside a building or within 1.5 m of its walls, on a pitch, track, playground, parking lot, paved or water area, or within 0.5 m of a stream's water. Trees may stand on the green stream banks.
- At most 2,000 trees per 500 m tile (the ones with the lowest random keep-number stay; mapped trees always stay). The cap stays per 500 m tile, but trees are one instanced mesh per model per 250 m block (`TREE_BLOCK` in `treeRules.ts`), so the camera and the sun's shadow pass skip blocks out of view instead of drawing a whole tile as soon as one corner shows. Measured with the performance panel at the start point on Rosh HaAyin, Ground: Detailed, chase camera (car at 831.6, 664.6): 500 m cells 584 kTRI / 159 calls; 250 m blocks 350 kTRI / 194 calls; 125 m blocks 212 kTRI / 252 calls (-64% kTRI, +93 calls). 250 m is kept: 125 m cut triangles the most but made 392 meshes for the 9 tiles around the car (35 at 500 m) and drove the draw calls up, and frame rates were lower when driving. Whole-town mode (measured at 125 m): 1,736 to 1,497 kTRI. They are not obstacles: the car drives through them, the chase camera isn't pulled in by them and a click goes through them. Ground: Plain hides them, and unloading a tile frees its instance buffers while the six model geometries stay shared.

### playgrounds
- Each playground (`@surface: playground`) gets one low-poly wooden playset, about 1,200 triangles: a netted tower with a pyramid roof and step ladder, a spiral tube slide, a sagging rope bridge to a second slatted deck with a straight slide, a climbing wall, a hammock net, stepping logs and two khaki shade sails on steel poles. It is 13 m long and 7.4 m deep at full size.
- The normalizer stamps `@playset` on each playground: the string `"x,y,radius,angle"` of the largest circle inside the polygon (meters, [x east, y north]) and the angle of its longest outer edge in radians (`data/scripts/playset.js`). The tiler copies it to every piece of a playground cut at a tile border, and only the piece whose polygon contains the anchor builds the playset, so a playground split across tiles has exactly one. Re-run `npm run normalize` and `npm run tile` for towns normalized before this.
- The playset stands at the circle's center, turned along the longest edge and scaled by `clamp(radius / 7.3, 0.4, 1)`. A playground without `@playset` gets none.
- One pair of instanced meshes per tile (solid parts and nets, the nets alpha-tested), in the same group as the trees, so Ground: Plain hides them. They are not obstacles: the car drives through, the chase camera ignores them and a click goes through. Unloading a tile frees its instance buffers while the geometries stay shared.

### navigation
- Press `N`, or the arrow button, first in the row at the bottom right, to open the Navigation dialog. It lists the town's favorites (save them with `F`) with their straight-line distance from the car. Navigate asks the server for the shortest legal route from the car (`POST /api/towns/:id/route`, see Routing) and closes the dialog.
- Guidance only: the route never steers the car. A card in the top-right corner, with the compass under it, names the next turn (`⟲ Roundabout, 2nd exit`, `↰ Turn left`, ...) with the road it leads onto, counts down the meters to it, and shows the destination with the distance and time left. When the turn after it comes within 80 m, a `then` line names it too. The card pulses 150 m and 50 m before each turn. Straight-throughs are only named when another way there is straighter. With Stick to roads on, you still choose each turn with `A` `D`.
- Leaving the route (more than 20 m off it for 2 s, or driving against it for 3 s) asks for a new route from where the car is, at most every 3 s; the card says `Rerouting…` only when that takes longer than 0.6 s. Go to on a favorite, or a new starting point, reroutes at once.
- Within 20 m of the destination the card shows `Arrived at ...` for 4 s and navigation ends. The card's `×`, or Stop in the dialog, ends it at any time. While it runs, the arrow button is solid navy.
- If no road leads near the favorite, the card shows the server's message for 6 s. If the server can't be reached it retries after 2, 4 and 8 s. Navigation is not saved: a reload starts without it.

### tile streaming
- The client fetches `/api/towns/:id/index` and keeps the 3 x 3 tiles around the car's tile loaded, which reaches 500 m past the car, beyond the 450 m fog.
- Tiles more than 2 rings away are disposed, and in-flight requests for them are aborted.
- At most 4 requests run at once, and one tile is built per frame, or one neighbour rebuilt that a new tile's tunnel reaches under. A failed request is retried after 1, 2 and 4 seconds.
- Press `B` to open the tile map and watch which tiles are loaded as the car drives.
- Collision, the street name, the start point and picking use only the tiles around the car.
- Set `TOWN_LOAD_MODE = 'whole'` in `client/src/config.ts` to load the whole town from `/api/towns/:id` instead.

### api
- `GET /api/towns/:id` - a normalized town, e.g. `/api/towns/raw_min_tidhar2` reads `data/town_meters_raw_min_tidhar2.geojson`
- `GET /api/towns/:id/index` - the town's tile index, e.g. `/api/towns/rosh_haayin/index` reads `data/tiles/rosh_haayin/rosh_haayin_index.json`: tile size, grid range, bbox and the list of non-empty tiles with their counts
- `GET /api/towns/:id/tiles/:tx/:ty` - one tile, e.g. `/api/towns/rosh_haayin/tiles/-1/-1` reads `data/tiles/rosh_haayin/rosh_haayin_-1_-1.geojson`. 404 for tiles that are not in the index
- Both are cached for 5 minutes. Generate the files with `npm run tile -- <town>`. `GET /api/towns/:id` still returns the whole town, for debugging.
- `POST /api/towns/:id/route` - the shortest legal route by distance; see Routing below

### routing
`POST /api/towns/:id/route` with `{ "from": { "x", "y", "bearing" }, "to": { "x", "y" } }` in the town's map meters (x east, y north; bearing in degrees clockwise from north) returns a `Route` (`shared/src/route.ts`): the distance, the polyline, one stretch per road piece (highway, one-way, name), the snapped start and destination, and one maneuver per junction (`roundabout` with its exit number, `left`, `slight_right`, ...).

```
curl -s -X POST localhost:3000/api/towns/rosh_haayin/route -H 'content-type: application/json' \
  -d '{"from":{"x":-18.3,"y":-7.9,"bearing":0},"to":{"x":-2009,"y":609}}'
```

- The server builds the town's road graph from `data/town_meters_<town>.geojson` on the first route request (roads cut at every junction and dead end, by OSM node id), keeps it in memory, and rebuilds it when the file changes. Rosh HaAyin: 2,370 nodes and 4,636 directed edges, built in about 20 ms.
- The search is edge-based A* with the straight line to the destination as its heuristic, so it returns the same shortest route as Dijkstra while settling far fewer edges; a route takes a few milliseconds.
- Respected: one-way roads (`oneway`, `junction=roundabout`, the same rules as the tiler, shared in `data/scripts/roadRules.js`), turn restrictions with a via node, and no U-turns except at dead ends. The car joins the road in the direction it faces (standing on a junction node, it counts as arriving there); turning back costs 50 m, and such a route starts with a `uturn` maneuver at 0 m.
- Not respected: turn restrictions with a via way (skipped and counted in the log), access tags, speeds and traffic signals. The cost is distance only.
- Errors: 400 for a bad body, 404 for an unknown town, 422 when no road is within 60 m of either end or there is no legal route.


### data
'data' dir contains the input files with scripts that initiate it.

files:
-  raw.geojson - the raw geojson file exported from outer source. For example 'https://overpass-turbo.eu/
- raw_<town>.osm.json - a raw Overpass OSM JSON export (see export below). Preferred over GeoJSON: it keeps node ids, tagged nodes and turn restrictions.
- town_meters.geojson - generated from raw.geojson. Same entities, with [x east, y north] coordinates in meters around the town center. Not for use in map tools, which expect lat-lon.

scripts:
- normalize_coordinates.js - adjusts the lat-lon coordinates of raw.geojson entities into town_meters.geojson. Run with `npm run normalize`, or `npm run normalize -- other.geojson` to use a different raw file in the data dir, which writes town_meters_other.geojson. An input with an `elements` array is raw OSM JSON: it is converted with osmtogeojson, and a trailing `.osm` is dropped from the name (`other.osm.json` writes town_meters_other.geojson). An optional second argument sets the town id: `npm run normalize -- raw_rosh_haayin.osm.json rosh_haayin` writes town_meters_rosh_haayin.geojson.
- dem/ - ground elevation tiles downloaded by `npm run dem` (gitignored), e.g. N32E034_FABDEM_V1-2.tif.
- tile_town.js - splits a normalized town into tiles. Run with `npm run tile -- <town>` (e.g. `rosh_haayin` reads town_meters_rosh_haayin.geojson), or `npm run tile -- <town> 1000` for a different tile size in meters. When the town's DEM is in `data/dem/`, every cell of the tile grid gets a tile (empty ones too, so the ground has no holes) and each tile gets `heights`; otherwise the tiles have no heights and it prints `No heights: run npm run dem -- <town>`. When `data/survey/<town>.csv` is there too, the heights are the DEM merged with the survey and the log adds how many posts in the town's bbox are survey, blend and corrected DEM; otherwise it prints `Survey: none for <town>`. With a survey it also writes `heights.rock` into each tile with cliffs, and logs `Rock: N cells in M tiles, from K cliffs`: base64 of a bitmask over the tile's 50 × 50 cells (rows south to north, each west to east, bit `i` of byte `i >> 3` is cell `i`). A marked cell is one a survey cliff crosses, except those a neighbouring tile's road reaches into. With Heights on, the client draws a ledged limestone face over these cells (`client/src/scene/rock.ts`), cut away under roads and with no trees on it; heights, the car and the camera are unaffected. With the DEM present it also stamps `@grade` on every bridge and tunnel piece (`grade.js`: connected ways of the same kind and layer sign form a chain, graded from the ground at one end to the ground at the other; bridges that branch or join along the way share one height at every joint; a tunnel that branches falls back to each way between its own ends).
- fetch_dem.js - `npm run dem -- <town>`: lists the 1° cells within 1 km of the town's bbox and pulls each one's .tif out of FABDEM's 10° zip (1.6 GB) with HTTP range requests, so only the needed files are downloaded.
- dem.js - reads the GeoTIFFs and samples them with Catmull-Rom bicubic across file seams. Each tile's `heights` is a 10 m grid of 53 × 53 posts (the tile's 51 × 51 plus a 1-post ring for edge normals), as Int16 centimeters above an integer `base`, base64-encoded (about 7.5 KB per tile). Neighbouring tiles hold identical values for the posts they share. The index gets `heights` (source, step, min, max) and each tile entry `minHeight` / `maxHeight`, in meters above sea level.
- survey/ - survey points downloaded by `npm run survey` (gitignored), e.g. rosh_haayin.csv with columns `x_itm,y_itm,z,layer`.
- fetch_survey.js - `npm run survey -- <town>`: asks the municipality's GIS (MapGuide, anonymous `SELECTFEATURES`) for each layer configured in survey.js and writes them to `data/survey/<town>.csv`, whole or not at all. For Rosh HaAyin: spot layers 1501-1504 and the 2014 survey, not 1505, which is on the roofs.
- survey.js - loads the CSV into town meters (ITM to WGS84 by itm.js, then moved 5 m west and south onto OSM's buildings), drops bad points and 2014 points within 15 m of a newer one, and averages points within 0.5 m. `openMergedDem` gives FABDEM corrected by the survey: within 30 m of a point, a plane fitted to the survey's offset from FABDEM and capped to the offsets it was fitted to; beyond 80 m, a smoothed regional offset; a blend between. The correction is then smoothed over about 10 m, mixing only similar values, so small wobbles go and real steps such as retaining walls stay. Towns without a survey keep FABDEM as it is. The smoothing rounds off cliffs, so `findCliffs` picks them out of the points: pairs at most 14.5 m apart that differ by 5 m or more at 35° or steeper, grouped where their midpoints are within 15 m, keeping groups of 3 or more pairs that don't all share one point. Posts on the cells they cross take the nearest point's offset unsmoothed, except within 6 m of a road's edge.
- survey_check.js - dev only, `node data/scripts/survey_check.js rosh_haayin`: hides the points around 200 spots and compares how well the local fit and the regional offset predict them, to choose the 30 m and 80 m thresholds.

pipeline: `raw_<town>.osm.json` (or `.geojson`) -> `npm run normalize` -> `town_meters_<town>.geojson` -> (`npm run dem`, `npm run survey`) -> `npm run tile` -> `tiles/<town>/`

elevation source: [FABDEM V1-2](https://data.bris.ac.uk/data/dataset/s5hqmjcdj8yo2ibzi9b4ew3sn) (Hawker et al. 2022, University of Bristol, released January 2023), Copernicus GLO-30 with buildings and forests removed, 1 arc-second (about 30 m). Licensed CC BY-NC-SA 4.0: free for non-commercial use with attribution, so the app must not be used commercially with these heights. Check the license on the dataset page before a release.

In Rosh HaAyin the FABDEM heights are corrected with the municipality's ground survey from its public GIS (`gisrh.taldor.co.il`). The data belongs to the municipality, so it is downloaded by each user and not committed.

export (manual): in https://overpass-turbo.eu/ run

```
[out:json][timeout:240];
{{geocodeArea:Rosh HaAyin}}->.a;
( way["highway"](area.a); way["building"](area.a); )->.f;
.f out body;
node(w.f); out body qt;                       // every node of those ways, with its tags
rel(bw.f)["type"="restriction"]; out body;    // turn restrictions
(
  nwr["landuse"~"^(grass|meadow|farmland|forest|orchard|cemetery|construction|quarry|industrial|commercial|retail)$"](area.a);
  nwr["leisure"~"^(park|garden|dog_park|pitch|track|playground|sports_centre|swimming_pool)$"](area.a);
  nwr["natural"~"^(wood|scrub|water|tree|tree_row)$"](area.a);
  nwr["water"](area.a);
  nwr["amenity"="parking"](area.a);
  way["waterway"~"^(river|stream|canal|drain|ditch)$"](area.a);
)->.s;
(.s; >;); out body qt;                         // the areas, their member ways and every node
```

then Export -> Data -> raw OSM data, and save it as `data/raw_<town>.osm.json`. Use `out body` for the nodes, not `skel`, or the node tags are lost.

what the normalized town file keeps from an OSM export (backend only, served by `GET /api/towns/:id` but stripped from tiles):
- features have the same geometry and properties as an overpass-turbo GeoJSON export: `{ '@id': 'way/123', ...tags }`
- every way LineString also has a top-level `osm: { nodes: [id, ...] }`, 1:1 with its coordinates
- tagged nodes (traffic signals, stop signs, turning circles...) are Point features with id `node/<id>`
- the collection has `osm.restrictions`: the `type=restriction` relations as `{ id, tags, members: [{ type, ref, role }] }`

what it keeps of the surface data (TN-41; nothing is drawn from it until TN-42 to TN-44):
- every area that has a surface kind gets `properties['@surface']`: `grass`, `pitch`, `meadow`, `scrub`, `forest`, `orchard`, `farmland`, `cemetery`, `playground` (which also gets `@playset`, see playgrounds), `track`, `parking`, `paved`, `construction`, `quarry`, `water` or `pool`. When an area carries several tags the most specific wins (a pitch inside a park is a pitch); the rules are in `data/scripts/surfaceRules.js`
- waterway lines (`river`, `stream`, `canal`, `drain`, `ditch`), `natural=tree_row` lines and `natural=tree` points are kept as they are
- dropped: `landuse=residential` (the default ground), `landuse=military`, `leisure=nature_reserve`, cliffs, peaks, hedges, parking points and other point features. Elements the export lists twice are merged
- only roads, buildings and their nodes set the town's origin and `bbox`, so a big military area can't move the town center. When the output file already exists its origin is reused, so favorites and start points stay where they were
- areas and waterways are clipped to the ground, the `bbox` plus 300 m on each side. Rings with fewer than 4 positions (a multipolygon cut off by the export area) are skipped and counted in the output

tiles (generated, git-ignored):
- tiles/<town>/<town>_<tx>_<ty>.geojson - one file per non-empty tile, a FeatureCollection in the same meter space as the town file, with the town's `origin` and `bbox` plus `tile: { tx, ty, size, bounds }`, so a tile is a valid town. Tiles leave out `osm` and the tagged-node Points (mapped `natural=tree` points stay), and add `junctions`: every drivable road node in the tile where 3 or more branches meet (`kind: 'junction'`) or a road ends (`kind: 'dead_end'`), as `{ id, x, y, kind, control?, branches }`. `id` is the OSM node id, or `null` for towns without node ids, which are matched by coordinates. `control` is the node's `traffic_signals`, `stop`, `give_way`, `mini_roundabout` or `turning_circle` tag. Each branch is one direction a road leaves the node in: a unit vector `dx`, `dy` toward the next vertex, the road's `highway`, `lanes` and `name`, and `flow`: `both` for two-way roads, `out` when one-way traffic leaves along it, `in` when it may only arrive.
- tiles/<town>/<town>_index.json - `town`, `source`, `units`, `origin`, `bbox`, `tileSize`, `grid` (`minTx`, `maxTx`, `minTy`, `maxTy`) and `tiles`: one entry per tile with `tx`, `ty`, `file`, `buildings`, `roads`, `other`, `junctions`, `surfaces`, `water` and `trees` counts and `bytes`.

The grid is anchored at the origin (0, 0): `tx = floor(x / size)`, `ty = floor(y / size)`, y north, so tile (0, 0) covers x 0 to 500 and y 0 to 500. The default size is 500 m: a 3 x 3 window of tiles around the car reaches 500 m past it, beyond the 450 m fog. A building goes whole to the tile of its centroid. A road or waterway is cut where it crosses a tile border; each piece keeps the road's properties and id and gets `properties.part` (0, 1, 2...). A surface area (`@surface`) is clipped to every tile it overlaps, holes included, and each piece keeps the feature's id and tags and gets `part` too (a feature that lies in one tile stays whole, with no `part`). Pieces under 1 m² are dropped. The `surfaces` count has the land areas, `water` the water and pool areas and waterway lines, and `trees` the mapped trees and tree rows. Re-running deletes and rewrites `tiles/<town>/`.
