# Toque Local

Fútbol local en navegador con formatos 1v1, 3v3, 5v5 y 11v11. La pantalla del computador muestra el partido y los celulares funcionan como mandos en tiempo real por WebSocket (vía Wi-Fi local o túnel HTTPS público). Se puede jugar solo contra la CPU o compartir equipo con amigos.

## Jugar

1. Instala dependencias con `npm install` y ejecuta `npm start` con Node.js 22 o posterior.
2. Abre [el juego](http://localhost:4173/) en el computador. Elige un formato y pulsa **Jugar** para usar el teclado:
   - **W A S D** o flechas: moverse
   - **J**: pase (el control cambia automáticamente al compañero que recibe el balón)
   - **K**: mantener para cargar tiro y soltar para patear
   - **L**: cambiar manualmente de futbolista
   - **Espacio**: entrada / barrida
   - **Esc** (o **P**): pausar / reanudar
3. Para usar celulares, escanea el código QR flotante de la esquina inferior derecha (o pulsa **Conectar mandos**). Puedes alternar entre **INTERNET** (túnel HTTPS para datos móviles o redes aisladas) y **WIFI LOCAL** (misma red local).
4. En el celular elige **Azul** o **Naranja**. Cada mando controla a un futbolista de su lado y cambia automáticamente al jugador que tenga la posesión. La CPU controla dinámicamente al resto de ambos equipos.

Si necesitas forzar una IP local específica, inicia el servidor con `LAN_HOST`. Puedes desactivar el túnel público con `NO_TUNNEL=1` y cambiar el puerto con `PORT`.

Antes de jugar, abre **Alineaciones**, elige Azul o Naranja y selecciona un esquema. Puedes arrastrar a cada futbolista o moverlo con las flechas cuando tenga el foco. Los ajustes se guardan en el navegador por equipo y formato.

## Probar

Ejecuta `npm test` para comprobar la física del balón y regate, el cambio automático de control, la IA de equipo completo, el servidor WebSocket y la generación de códigos QR.
