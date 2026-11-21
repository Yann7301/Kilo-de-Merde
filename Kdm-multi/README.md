# Kilo de merde : serveur multijoueur (version 0.1)

Aucune bibliothèque à installer : il faut seulement **Node.js 22 ou plus**.

## Contenu
- `engine.js` : toutes les règles du jeu (vote, distribution, tours, tape, feinte, tas, 7 chasse d'eau, bonus). Aucun affichage. Le serveur décide de tout.
- `bot.js` : robot joueur (il ne voit que ce que voit un vrai joueur). Sert aux tests, à remplir les places vides, et à reprendre la main d'un joueur déconnecté.
- `server.js` : serveur WebSocket (salles par code, reconnexion, limite de débit). Sert aussi les fichiers du jeu pour tester sur le Wi-Fi.
- `test-engine.js`, `test-fuzz.js`, `test-ws.js` : les tests.

## Lancer les tests
    node test-engine.js 300      # 300 parties de robots, horloge simulée (quelques secondes)
    node test-fuzz.js 150        # actions truquées envoyées à tout moment
    node test-ws.js              # 4 clients réseau + 1 robot, reconnexion, confidentialité (environ 20 s)
    npm test                     # les trois d'un coup

## Lancer le serveur
    node server.js                                   # port 8080
    PORT=9000 node server.js                         # autre port
    STATIC=../kilo-de-merde node server.js           # sert aussi le jeu (test sur le Wi-Fi)

### Sur Termux (Android)
    pkg install nodejs
    cd ~/kdm-multi
    STATIC=$HOME/kilo-de-merde node server.js
Le téléphone qui fait tourner le serveur affiche son adresse Wi-Fi avec `ifconfig` (cherche `192.168...`). Les autres téléphones ouvrent `http://192.168.x.x:8080`.
Une page en `https://` (GitHub Pages) ne peut pas se connecter à un serveur non sécurisé `ws://` : en test, le jeu est donc servi par le serveur lui-même. En ligne, il faudra `wss://`.

## Messages réseau (JSON)
Client vers serveur : `hello {name, id?}`, `create`, `join {room}`, `leave`, `bonus {slots}`, `start {n}`, `a {a:{t:...}}` (actions : `vote {k}`, `give {i}`, `tap`, `follow`, `feint`, `flush`, `bonus {id,target}`), `ping`.
Serveur vers client : `welcome {id}`, `room {...}`, `state {v, seat}`, `ev {list}`, `refused {err}`, `err {msg}`, `left`, `pong`.
Le champ `id` reçu à `welcome` est le jeton de session : à garder pour revenir dans une partie en cours.

## Pas encore fait
Intégration dans le jeu (salon, affichage), hébergement en ligne en `wss://`, comptes joueurs, inventaire et or côté serveur, vérification des achats.
