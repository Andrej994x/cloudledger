# C7.1 — Visual verification

Screenshots of all screens were compared by eye: the baseline at five sizes (390×844, 667×375, 820×1180,
1280×720, 1920×1080) and the final build at the same sizes and at 320×568, 1440×900 and 3440×1440. Firefox and
WebKit were compared at 390×844, 820×1180 and 1280×720. They come from emulated browsers, not from devices.

All pictures show synthetic data. The upper row is the baseline (`8328eaf`), the lower row is C7.1.

## Phone, 390×844

![Dashboard, inventory, map, security and a report on a phone, before and after](./screenshots/mobile-390x844.jpg)

- Dashboard and report stay inside the screen; before, the browser shrank them to fit content that was too wide.
- The inventory shows health first and the other columns by scrolling; before, all columns but the name were gone.
- The map starts at a readable size, with the legend closed.
- Organization and client have a row of their own.

## Phone held sideways, 667×375

![Dashboard, inventory, map and a report on a phone held sideways, before and after](./screenshots/mobile-landscape-667x375.jpg)

## Tablet, 820×1180

![Dashboard, inventory, map and a report on a tablet, before and after](./screenshots/tablet-820x1180.jpg)

- The client infrastructure report fits; before, its right third lay outside the screen.
- The inventory shows all nine columns, its shaded edge says that there are more to the right.
- The map fills its box.

## Laptop, 1280×720

![Dashboard, inventory, map and connections on a laptop, before and after](./screenshots/laptop-1280x720.jpg)

## Desktop, 1920×1080

![Dashboard, inventory, map and costs on a desktop, before and after](./screenshots/desktop-1920x1080.jpg)

The desktop layout is unchanged apart from long names, which now wrap; with very long names the inventory
therefore shows all nine columns without scrolling. From 2000 px on, the content may be 1760 px
wide instead of 1400 px.

The empty stripe in the middle of the older dashboard pictures is the sticky header, which the full-page capture
drew at its scrolled position. It is not a defect of the application.

## Found while looking at the pictures

Two things that the measurements did not notice were corrected: the map did not fit itself again when only its height
changed, and on a phone held sideways its legend and mini map covered the resources. The interaction tests now cover
the first and the legend.
