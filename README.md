# Jokkoo — Plateforme de discussions anonymes (MVP)

Jokkoo est une plateforme web permettant à des adultes (**18 ans et plus**) de discuter gratuitement et anonymement par texte avec une personne choisie au hasard, avec option d'échange de coordonnées payant conditionné à une confirmation serveur et au consentement mutuel.

## Ce qui est implémenté

- **Espace public & Chat temps réel**
  - Accueil responsive (thème sombre / clair), compteurs réels de visiteurs en ligne et disponibles (`online` / `waiting`).
  - Portail de confirmation **18 ans et plus** avant création de session (`POST /api/session`).
  - Pages légales accessibles dans l'interface : *Politique de confidentialité* et *Conditions d'utilisation*.
  - Matchmaking aléatoire en mémoire et chat privé Socket.IO avec horodatage, indicateur de saisie, boutons **Suivant**, **Quitter**, **Signaler** et **Bloquer** (`session_blocks` exclut les sessions bloquées).
  - Détection côté serveur des coordonnées dans le chat gratuit (e-mails, numéros de téléphone, URLs/liens, identifiants `@pseudo`).
- **Paiement à l'acte & Consentement mutuel**
  - Architecture isolée pour **Wave** et **Orange Money** dans `server/src/payments/providers.js` (aucune simulation : les prestataires sont signalés comme non configurés tant que leurs clés d'API ne sont pas renseignées).
  - Conservation du tarif appliqué à la création (`contact_share_requests.applied_price`).
  - Webhooks sécurisés (`POST /api/payments/webhook/:provider`) avec vérification HMAC-SHA256 sur le corps brut et protection d'idempotence.
  - Consentement bilatéral obligatoire (`contacts:respond`) : si le destinataire refuse après un paiement confirmé, le montant payé est automatiquement crédité sur la session (`session_credits`).
- **Administration**
  - Connexion admin protégée par mot de passe hashé (`bcryptjs`) + JWT.
  - Tableau de bord : stats temps réel, visiteurs (24h / 7j / 30j), conversations, bans/suspensions actifs.
  - Gestion du tarif en FCFA, historique des changements de prix (`price_history`) et activation/désactivation des paiements.
  - Modération des signalements (`Ignorer`, `Suspendre 24h`, `Bannir` avec déconnexion immédiate).
  - Consultation des métadonnées de conversations (sans exposer les messages privés), liste des transactions et **export CSV** (`/api/admin/payments/export.csv`).
- **Sécurité & Rétention**
  - `helmet`, `cors`, rate-limiting API et Socket.IO anti-spam (`chat:message`, `match:find`, `chat:next`, `chat:report`).
  - Purge automatique des données temporaires expirées (`DATA_RETENTION_DAYS`, défaut 30 jours), en conservant les enregistrements liés à des paiements ou signalements.

## Prérequis

- Node.js 20+
- npm
- Une base PostgreSQL (ex. [Supabase](https://supabase.com/))


## Installation et lancement en local

```bash
npm run install:all
npm run dev
```

- Frontend : http://localhost:5173
- API santé : http://localhost:4000/api/health

Au démarrage, le serveur exécute la migration idempotente des tables (également disponible dans `server/database.sql`).

## Déploiement 100 % gratuit  (Netlify + Supabase)

Le projet est configuré pour tourner intégralement sur **Netlify** (frontend + Netlify Functions dans `netlify/functions/api.mjs`) et **Supabase** (PostgreSQL + Supabase Realtime) sans serveur externe :

1. **Supabase** :
  
2. **Netlify** :
