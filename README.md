# Toque Local

Fútbol local en navegador con formatos 1v1, 3v3, 5v5 y 11v11. La pantalla del computador muestra el partido y los celulares conectados a la misma red funcionan como mandos. Se puede jugar solo contra la CPU o compartir equipo con amigos.

## Jugar

1. Ejecuta `npm start` con Node.js 22 o posterior.
2. Abre [el juego](http://localhost:4173/) en el computador. Elige un formato y pulsa **Jugar** para usar el teclado. Mueve con **W A S D**, pasa con **J**, carga y suelta el tiro con **K**, cambia de futbolista con **L** y haz una entrada con **Espacio**.
3. Para usar celulares, abre **Conectar mandos** y escanea el QR o escribe el enlace que muestra el juego. El QR requiere `qrencode` disponible en el computador. Los teléfonos deben estar en la misma red.
4. Elige **Azul** o **Naranja** en cada celular. Cada mando controla a un futbolista de su lado. La CPU mueve a los demás.

Si el enlace muestra una interfaz de red equivocada, inicia el servidor con `LAN_HOST` igual a la dirección del computador en la red compartida. Puedes cambiar el puerto con `PORT`.

Antes de jugar, abre **Alineaciones**, elige Azul o Naranja y selecciona un esquema. Puedes arrastrar a cada futbolista o moverlo con las flechas cuando tenga el foco. Los ajustes se guardan en el navegador por equipo y formato.

## Probar

Ejecuta `npm test` para comprobar rodadura, postes y cruces de la línea de gol. Para la prueba presencial, conecta tres celulares, juega dos contra uno y prueba movimiento y tiro simultáneos, el cambio de futbolista y la desconexión de un mando.

Si una entrada golpea al rival antes de tocar el balón, el juego cobra falta y concede un tiro libre. Los límites del campo siguen usando rebotes.
