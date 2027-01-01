# Regolith theme

Paseo’s Light and Pure black palettes for Pi Roam. Light has a white page and a cool grey sidebar. Dark has a black
page and sidebar, with fields and panels just above black. Both use green for primary actions and links.

Both New and the project start screen show [Federica Galli’s Iceland waterfall](./images/waterfall.md). The photo loads from
Pi Roam, not Unsplash. The sidebar and open conversations keep their plain backgrounds.

Right-click and ⋯ menus take their cues from shadcn/ui: rounded panels, inset highlights, full-width dividers and
muted icons and shortcuts. Pi Roam still handles focus, keyboard navigation and actions.

The theme uses [Phosphor Light](https://phosphoricons.com/) for familiar Roam icons, including the sidebar, menus
and composer. CSS matches the original SVG path and viewBox exactly and changes only the drawing, not the element,
its colour or its accessible name. Unrecognised shapes and browsers without CSS `d` support keep the original icons.

Choose **System**, **Light** or **Dark** in your account under **Preferences → Appearance → Theme**, or use the
**Theme** command. System follows the device. Turning off Regolith theme in Plugins restores Pi Roam’s colours and icons
without changing anyone’s preference.

The plugin sets Elanor’s colour tokens on the page, including menus and dialogs. It keeps Pi Roam’s controls, fonts
and layout. It leaves Windows forced colours and browsers without CSS `light-dark()` on their existing styles.

## Updating icons

After updating Roam or changing the icon pairs in `scripts/theme-icons.ts`, run `npm run theme:icons` at the repo
root and commit the regenerated `plugins/theme/phosphor.module.css`. Only the CSS ships to the browser. If Roam
changes an outline before you regenerate, that icon falls back to stock.
