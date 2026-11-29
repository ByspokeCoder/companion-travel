# Companion Travel brand (draft, chosen by Claude, to confirm with Andrew)

## Colours (CSS custom properties in public/css/site.css)
| Token | Hex | Use |
|---|---|---|
| --ink | #123F3A | Deep teal. Headings, header, buttons |
| --ink-2 | #1D5C55 | Hover / secondary teal |
| --accent | #E8A33D | Warm amber. Highlights, call-to-action band accents |
| --paper | #FBF7F0 | Page background (warm off-white) |
| --card | #FFFFFF | Cards, forms |
| --text | #22302E | Body text |
| --muted | #5E6B69 | Secondary text |
| --line | #E4DDD0 | Borders, dividers |
| --guess | #FFF1A8 | Highlight for placeholder text |

## Fonts (Google Fonts)
- Headings: "Fraunces", weights 600 and 700, serif fallback
- Body and UI: "Inter", weights 400, 500, 600, sans-serif fallback

```html
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
```

## Shapes
- Corner radius 14px on cards, 999px (pill) on buttons
- Primary button: --ink background, white text. Light button: white background, --ink text.

## Shared styles
Reuse public/css/site.css (header, footer, .btn, .card, .container, form styles) so all pages match.
Shared links: Enquire → /enquire, Upload documents → /documents, Book a seat → /trips
