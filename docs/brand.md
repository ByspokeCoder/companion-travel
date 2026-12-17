# Companion Travel brand

Restyled 17 Dec 2026 after Andrew's design references (inspiration only, nothing copied):
olive greens and clean white pages, a tight sans-serif, pill navigation and buttons, a glassy
ticket-shaped journey search over a photo, and a coach-site booking flow (search bar, results list
with journey details, trip details beside the checkout steps).

## Colours (CSS custom properties in public/css/site.css)
| Token | Hex | Use |
|---|---|---|
| --ink | #2C3A1C | Deep olive. Headings, buttons, footer, trust strip |
| --ink-2 | #4A5E2A | Olive. Links, hover |
| --accent | #8FA35A | Moss. Dots, highlights |
| --accent-soft | #E7EDD8 | Pale moss. Chips, soft highlights |
| --paper | #FFFFFF | Page background |
| --paper-2 | #F6F7F2 | Soft section background |
| --pill | #F0F1EC | Navigation capsule, light chips |
| --card | #FFFFFF | Cards, forms |
| --text | #1E2318 | Body text |
| --muted | #666B61 | Secondary text |
| --line | #E5E7DF | Borders, dividers |

## Fonts (Google Fonts)
- Headings and logo: "Inter Tight", weight 600 (logo 700 italic), tight letter spacing
- Body and UI: "Inter", weights 400, 500, 600

```html
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:ital,wght@0,500;0,600;0,700;1,600;1,700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
```

## Shapes
- Corner radius 18px on cards, 999px (pill) on buttons and navigation
- Primary button: --ink background, white text. Outline button: white with a fine grey border.
- Eyebrow labels: small uppercase, wide letter spacing, muted, centred above section titles

## Shared styles
Reuse public/css/site.css (header, footer, .btn, .card, .container, form styles) so all pages match.
Booking pages add public/css/booking.css (search bar, results list, steps, trip details panel).
