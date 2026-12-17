# Intégration CRM + API de réservation — MOUJA TAGHAZOUT

Ce dossier contient le système complet de réception et de gestion des demandes de réservation du formulaire Booking du site.

## Architecture

- **Site public (Astro 5 statique)** : `src/pages/booking.astro` envoie une requête POST JSON vers l'endpoint serveur `/api/booking`.
- **Intermédiaire serveur Cloudflare Pages** (secret côté serveur) : `functions/api/booking.js` (Cloudflare Pages Function). Il valide les données, applique une origine autorisée, puis appelle l'API Apps Script avec le secret.
- **Fallback Vercel** (optionnel) : `api/booking.js` garde la même logique si le déploiement est fait sur Vercel.
- **API publique Apps Script** : `integrations/google-apps-script/api-public/Code.gs`. Reçoit uniquement les demandes valides, vérifie le secret, dédoublonne par `requestId`, puis écrit dans Google Sheets.
- **Google Sheets** : base de données unique (onglet `Reservations`).
- **CRM privé Apps Script** : `integrations/google-apps-script/crm-private/Code.gs` + `Index.html`. Interface admin privée pour consulter/filtrer/mettre à jour les demandes.

Les deux projets Apps Script sont **indépendants** mais connectés au **même Google Sheet** (même `SHEET_ID`).

## Champs réels utilisés (basés sur le formulaire Booking)

Champs du formulaire :
- `name` (obligatoire)
- `email` (obligatoire)
- `travelDates` (optionnel, texte libre ex. "12-19 April") — correspond au champ `dates`
- `packageId` / `packageName` (optionnel, sélection parmi les packages réels)
- `accommodationId` / `accommodationName` (optionnel, sélection parmi les hébergements actifs réels)
- `message` (optionnel)
- `website` (honeypot antispam, doit rester vide)

Métadonnées ajoutées automatiquement :
- `request_id` (UUID, idempotence/anti-doublon)
- `received_at`
- `status` (par défaut : `Nouveau`)
- `last_modified_at`
- `source_page`
- `source_url`
- `notes_internal` (CRM uniquement)

## Structure Google Sheets (onglet `Reservations`)

Colonnes (ordre fixe) :
1. `request_id`
2. `received_at`
3. `status`
4. `last_modified_at`
5. `name`
6. `email`
7. `travel_dates`
8. `package_id`
9. `package_name`
10. `accommodation_id`
11. `accommodation_name`
12. `message`
13. `source_page`
14. `source_url`
15. `notes_internal`

## Sécurité (points importants)

- `BOOKING_API_SECRET` **ne doit jamais** être exposé dans le navigateur, le HTML, le JS public ou `dist/`.
- L'API Apps Script exige le header `X-Api-Secret` et refuse les requêtes non autorisées.
- Validation stricte côté serveur (intermédiaire) **et** côté Apps Script.
- Anti-doublon par `requestId` (UUID) + verrouillage `LockService`.
- Protection contre injections de formules (préfixe `'` si valeur commence par `=`, `+`, `-`, `@`).
- Honeypot `website` (les bots qui le remplissent sont ignorés silencieusement).
- Limite de taille de payload.
- Le CRM doit être déployé avec accès restreint (administrateurs uniquement).
- Le Google Sheet ne doit **jamais** être public.

## Installation pas à pas

### 1) Créer le Google Sheet
1. Créer un nouveau Google Sheet (ex. `MOUJA - Reservations`).
2. Copier l'ID du Sheet depuis l'URL : `https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit`.

### 2) Créer le projet Apps Script CRM (privé)
1. Ouvrir le Google Sheet > **Extensions > Apps Script** (projet lié) *ou* créer un projet Apps Script autonome.
2. Remplacer le contenu de `Code.gs` par `integrations/google-apps-script/crm-private/Code.gs`.
3. Créer un fichier HTML nommé `Index.html` et y coller `integrations/google-apps-script/crm-private/Index.html`.
4. Dans **Paramètres du projet > Propriétés du script**, ajouter :
   - `SHEET_ID` = l'ID du Google Sheet
5. Exécuter la fonction `setup()` une fois (autoriser les permissions). Cela crée/répare l'onglet `Reservations`, les en-têtes, la mise en forme et la validation des statuts.
6. Vérifier que l'onglet `Reservations` contient les 15 en-têtes.

### 3) Déployer le CRM privé
1. **Déployer > Nouveau déploiement > Type : Application Web**.
2. Description : `MOUJA CRM Privé`.
3. **Exécuter en tant que** : Moi.
4. **Qui a accès** : **Moi uniquement** (ou utilisateurs Workspace autorisés). Ne pas choisir "Tout le monde".
5. Déployer et conserver l'URL du CRM (privée).
6. Tester l'ouverture du CRM : tableau de bord, filtres, détail, changement de statut, notes.

### 4) Créer le projet Apps Script API (public, protégé par secret)
1. Créer un **deuxième projet Apps Script autonome** (https://script.google.com > Nouveau projet). Ne pas mélanger avec le CRM.
2. Remplacer `Code.gs` par `integrations/google-apps-script/api-public/Code.gs`.
3. Dans **Paramètres du projet > Propriétés du script**, ajouter :
   - `SHEET_ID` = le même ID du Google Sheet
   - `API_SECRET` = un secret aléatoire long (>= 32 caractères)

Exemple de génération de secret (PowerShell) :
```powershell
[Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }) -as [byte[]])
```

### 5) Déployer l'API publique
1. **Déployer > Nouveau déploiement > Type : Application Web**.
2. Description : `MOUJA Booking API`.
3. **Exécuter en tant que** : Moi.
4. **Qui a accès** : **Tout le monde** (nécessaire pour que l'intermédiaire serveur puisse appeler le Web App). La sécurité repose sur le secret `X-Api-Secret` + validation.
5. Déployer et copier l'URL Web App (se termine par `/exec`).

> Note : les Web Apps Apps Script ne permettent pas de définir des codes HTTP personnalisés via `ContentService`. L'API renvoie un JSON avec `ok: true/false` et un `error`/`message`.

### 6) Configurer l'intermédiaire serveur (Cloudflare Pages)
Le site est statique et peut être déployé sur Cloudflare Pages. L'endpoint serveur est fourni par la **Cloudflare Pages Function** `functions/api/booking.js` (route: `/api/booking`).

Dans Cloudflare Pages > **Settings > Environment variables** (Production, et Preview si besoin), ajouter :
- `GOOGLE_SCRIPT_URL` = URL Web App Apps Script (`.../exec`)
- `API_SECRET` = le même secret que dans Apps Script (Script Property `API_SECRET`)

Ne pas préfixer par `PUBLIC_` et ne pas mettre ces valeurs dans le code client.

#### Alternatives
- **Vercel** : utiliser `api/booking.js` avec `BOOKING_API_URL` et `BOOKING_API_SECRET`.
- **Netlify** : adapter en Netlify Function avec les mêmes variables.
- **Serveur Node/Express** : exposer un endpoint POST `/api/booking` avec la même logique.
- **Astro SSR/hybrid** : non recommandé ici (projet statique).

Dans tous les cas : le secret reste côté serveur uniquement.

### 7) Configurer le dev local (optionnel)
1. Copier `.env.example` vers `.env` (ou configurer les variables dans l'environnement d'exécution serveur).
2. Renseigner `BOOKING_API_URL` et `BOOKING_API_SECRET`.
3. Pour tester localement la fonction Vercel : utiliser `vercel dev` (si disponible). Le serveur statique Python (`serve.py` sur :8231) **ne peut pas** exécuter `/api/booking`.

### 8) Connecter / vérifier le formulaire Booking
Le formulaire `src/pages/booking.astro` est déjà connecté :
- POST JSON vers `/api/booking`
- validation client + serveur
- honeypot
- état de chargement / désactivation du bouton
- message de succès uniquement après `ok: true`
- conservation des données en cas d'erreur
- réutilisation du même `requestId` (sessionStorage) en cas de nouvelle tentative après échec
- préremplissage `accommodation` (et `package` si paramètre présent)

### 9) Test de bout en bout (après déploiement)
1. Ouvrir `/booking` sur le site déployé.
2. Soumettre une demande valide.
3. Vérifier la réponse UI de succès.
4. Vérifier une nouvelle ligne dans Google Sheets (`status = Nouveau`).
5. Ouvrir le CRM privé : la demande apparaît, les stats se mettent à jour.
6. Modifier statut + notes, enregistrer, recharger : la modification persiste.
7. Tester un doublon (même `requestId`) : l'API ne crée pas de deuxième ligne.
8. Tester une requête invalide (email manquant/mauvais, package invalide, secret absent) : refusée.
9. Tester un accès CRM non autorisé (compte non autorisé) : refusé par le déploiement Apps Script.

## Tests locaux effectués / non exécutés

Exécutés localement (code) :
- `npm run check` (Astro/TS)
- `npm run build` (24 pages + sitemap)
- Vérification visuelle sur `http://localhost:8231/booking` (formulaire rendu, champ honeypot présent, préremplissage `?accommodation=A01`).

Non exécutables localement sans déploiement manuel Google Apps Script / serveur :
- Soumission réelle vers Apps Script (nécessite `BOOKING_API_URL` + `BOOKING_API_SECRET` déployés).
- Vérification d'écriture dans Google Sheets.
- Vérification CRM en conditions réelles (déploiement Web App privé).
- Tests d'autorisation Apps Script (comptes autorisés/non autorisés).
- Test doublon réel bout-en-bout via Apps Script (la logique est implémentée : `requestId` + recherche + verrou).

## Fichiers modifiés/ajoutés

Ajoutés :
- `integrations/google-apps-script/crm-private/Code.gs`
- `integrations/google-apps-script/crm-private/Index.html`
- `integrations/google-apps-script/api-public/Code.gs`
- `integrations/google-apps-script/README.md`
- `api/booking.js`
- `.env.example`

Modifiés (intégration minimale) :
- `src/pages/booking.astro` (connexion API, préservation apparence, UX états)
- `src/styles/components.css` (styles statut/honeypot, sans changement visuel du layout)
- `.gitignore` (ignore `.vercel/`)

Aucun changement SEO/routes/Header/Footer/Hero/Mega Menu/images/contenu marketing. Aucune dépendance ajoutée. Aucun Git init.
