# Régie Projection

Web app autonome de régie de projection : une page de contrôle (la régie) + jusqu'à 2 fenêtres de sortie plein écran, des médias (vidéo, image, GIF, texte, horloge), un bus « préparation puis diffusion » et un mélangeur audio.
Tout tourne dans le navigateur (aucun serveur, aucune installation), hébergé sur GitHub Pages et installable comme outil web (PWA).

## 1. Mettre en ligne sur GitHub Pages

1. Crée un dépôt **public** sur GitHub (par exemple regie-projection).
2. Dans le dépôt : **Add file → Upload files**, dépose les fichiers du ZIP à la racine (index.html, output.html, style.css, common.js, app.js, output.js, sw.js, manifest.webmanifest, icon-192.png, icon-512.png, favicon-32.png), puis **Commit changes**.
3. **Settings → Pages** : Source = *Deploy from a branch*, Branch = main, dossier = / (root), puis Save.
4. Après une minute, l'adresse est https://TON-PSEUDO.github.io/NOM-DU-DEPOT/ (par exemple https://rico-272.github.io/regie-projection/).

Important : les fichiers doivent être à la racine du dépôt, pas dans un sous-dossier (sinon l'app s'ouvre mais les pop-ups de sortie ne retrouvent pas la même origine).

## 2. Installer l'app sur le Chromebook

- Ouvre l'adresse dans Chrome.
- Clique sur l'icône d'installation (petit écran avec flèche, à droite de la barre d'adresse) ou le bouton **Installer l'app** dans la régie, ou menu ⋮ → *Installer la page sous forme d'application*.
- Autorise les **pop-ups** pour ce site : icône à gauche de l'adresse → Paramètres du site → Pop-ups = Autoriser.

Après une mise à jour des fichiers, change la version dans sw.js (regie-projection-v1 → v2) pour que le cache se rafraîchisse, puis recharge la page.

## 3. Utilisation

### Les écrans
- La **page principale** s'affiche sur l'écran du PC : c'est la régie.
- En haut : **Sortie 1** et **Sortie 2**. Chaque clic ouvre (ou retrouve) une fenêtre pop-up de sortie. Mets cette fenêtre sur l'écran voulu, puis passe-la en plein écran.
- À droite de la régie : l'aperçu de ce qui est réellement diffusé sur chaque sortie, avec son état (HORS LIGNE, PRÊT · NOIR, EN DIRECT).

### Mise en place multi-écrans (Chromebook + 2 écrans)
1. Branche les écrans externes, étends l'affichage.
2. Ouvre la régie, clique sur Sortie 1 : une fenêtre s'ouvre. Glisse-la sur l'écran 1, puis plein écran (bouton plein écran ou la touche de plein écran de Chrome ; sous ChromeOS : bouton de la barre d'outils de la fenêtre → Plein écran).
3. Pareil avec Sortie 2 sur l'écran 2.
4. Reviens sur la fenêtre de la régie : elle reste sur écran principal.
Les fenêtres de sortie doivent rester dans le **même profil Chrome** que la régie (c'est comme ça qu'elles se parlent).

### La banque de médias
- **＋ Vidéo**, **＋ Image / GIF** : ajoute un ou plusieurs fichiers. Ils sont lus depuis la mémoire du navigateur (IndexedDB) : ils restent disponibles après un rechargement de la page, sur ce PC et ce profil uniquement.
- **＋ Texte** : écrit un texte (police, taille en % de la hauteur d'écran, couleur, gras, italique, alignement, fond).
- **＋ Horloge** : ajoute une **heure en temps réel** (24 h ou 12 h, avec ou sans secondes), une **date** (complète, sans le jour ou numérique) ou un **compte à rebours vers une date et heure précises** (par défaut le prochain minuit), avec un texte avant facultatif (« Nouvelle année dans ») et un texte à l'échéance (« Bonne année ! »). L'affichage se met à jour chaque seconde, y compris dans l'aperçu et l'écran régie. Le style et les réglages (affichage, échéance, textes, secondes, format) se modifient dans le panneau **Propriétés**. Comme tout le reste, l'horloge reste en préparation jusqu'à **Entrée**.
- Chaque élément de la banque a deux boutons : **→ Écran 1** et **→ Écran 2** (on peut aussi glisser-déposer un élément sur le panneau d'un écran).
- ✕ supprime le média de la banque et des écrans où il était placé.

### Préparation puis diffusion (bus PRÉPA → DIRECT)
1. **→ Écran 1** (ou 2) : l'élément s'affiche en grand dans la fenêtre de sortie, entouré d'un cadre pointillé bleu avec des poignées, mais **il n'est pas encore diffusé** : les autres écrans voient encore ce qui était en direct.
2. On prend son temps pour le recadrer dans la fenêtre de sortie :
   - glisser le cadre pour déplacer ;
   - tirer les poignées (coins et bords) pour redimensionner ;
   - molette de la souris pour zoomer ;
   - flèches du clavier pour déplacer finement (avec Maj : 5 fois plus) ;
   - **+** / **-** pour agrandir / réduire, **M** pour centrer ;
   - le curseur redevient visible pendant la préparation.
3. **Entrée** = diffuser (l'élément passe en direct). **Échap** = annuler la préparation.
   Ces touches fonctionnent dans la fenêtre de sortie (celle qui est en plein écran) comme dans la régie. Les boutons ⏎ Diffuser et Annuler sont aussi affichés.
4. Un seul élément en préparation par écran : charger un autre média remplace la préparation en cours.

### Objets diffusés (par écran)
Sous chaque panneau d'écran, la liste des objets en direct, du fond (bas de liste) vers le premier plan (haut de liste) :
- **interrupteur** : activer / désactiver l'objet (masqué de la sortie, sans être supprimé) ;
- **⏸ / ▶** (vidéos) : mettre en pause ou reprendre la lecture ;
- **▲ ▼** : changer l'ordre (premier plan / arrière-plan) ;
- **🗑** : retirer l'objet de l'écran.
- **Fond d'écran** : couleur de fond de la sortie (noir par défaut), avec raccourcis prédéfinis.

### Mélangeur audio (bouton 🎚 en haut)
4 groupes :
1. **Entrées · Écran 1** : une tranche par vidéo présente sur l'écran 1 (en préparation ou en direct). Le curseur règle son volume (0 à 150 %).
2. **Entrées · Écran 2** : idem pour l'écran 2.
3. **Sorties audio** : volume général de l'écran 1 et de l'écran 2, avec bouton 🔊/🔇 pour couper chaque sortie.
4. **Master** : volume général des deux sorties.
Les vumètres s'animent quand la fenêtre de sortie correspondante est ouverte. Les textes n'ont pas d'entrée (pas de son).

À savoir sur le son :
- Chrome bloque le son tant que personne n'a cliqué dans la page de sortie : un bouton vert **« Cliquer pour activer le son »** apparaît en bas de la sortie au premier lancement, et un simple clic ou une touche n'importe où dans la sortie suffit à débloquer.
- Le son sort par la carte son du PC (sortie par défaut de Chrome), pas par une sortie HDMI différente selon l'écran.

### Raccourcis clavier (régie)
- **Entrée** : diffuser la préparation en cours
- **Échap** : annuler la préparation
- **1** / **2** : ouvrir (ou retrouver) la fenêtre Sortie 1 / Sortie 2

## 4. Limites connues
- Les fichiers sont stockés dans le navigateur du Chromebook (pas de cloud) ; un autre PC ne les verra pas.
- Au rechargement de la page régie, les écrans repartent au noir ; la banque, les fonds et les volumes sont conservés.
- Les vidéos ne bouclent pas et ne se synchronisent pas entre elles ; un objet réactivé après avoir été désactivé repart de zéro.
- Les fenêtres pop-up doivent être autorisées pour le site ; sans cela, la régie affiche « Fenêtre bloquée ».
- Le son d'une vidéo ne peut pas être envoyé vers une sortie physique différente de la sortie par défaut du PC.

## 5. Fichiers
- index.html : la régie (page principale)
- output.html : la fenêtre de sortie (une par écran)
- style.css : thème sombre
- common.js : fonctions partagées (styles de texte, cadrage, calcul de l'horloge / date / compte à rebours)
- app.js : logique de la régie (banque, écrans, aperçus, mélangeur, clavier)
- output.js : logique de la sortie (rendu en direct, couche préparation, audio)
- sw.js : cache du service worker (PWA, hors-ligne)
- manifest.webmanifest : installation comme app
- icon-192.png, icon-512.png, favicon-32.png : icônes
