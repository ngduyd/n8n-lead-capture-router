# Field mapping

| Inbound field | Normalized field | Notes |
|---|---|---|
| `name` / `full_name` | `name` | trimmed, title-cased fallback "Unknown" |
| `email` | `email` | lowercased, validated |
| `phone` | `phone` | digits/+ kept |
| `company` | `company` | optional |
| `source` | `source` | form/chat/ads/manual |
| `message` / `notes` | `message` | trimmed, max 2000 chars |
| `budget` | `budget` | optional numeric/string |

## Routing output

| Output | Meaning |
|---|---|
| `hot` | has buying intent / budget / urgent keyword -> notify sales now |
| `warm` | valid lead but low intent -> nurture + auto reply |
| `spam` | junk/disposable/blocked keywords -> log only |
| `duplicate` | same email seen in 24h window -> update last_seen, no new notify |
