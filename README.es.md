# AWG-Easy 3

[English](README.md) | [Русский](README.ru.md) | [فارسی](README.fa.md) | [Español](README.es.md) | [简体中文](README.zh-CN.md)

## Qué es AWG-Easy 3

Un panel Docker sencillo para **AmneziaWG 3.x**. Es un fork independiente y no comercial de [JohnnyVBut/awg-easy](https://github.com/JohnnyVBut/awg-easy), reconstruido para instalaciones limpias de AWG 3.x.

> Versión actual: **1.0.3**, con el motor AWG **v3.1.20261116**. Los perfiles existentes siguen siendo válidos. Consulte las [notas de la versión](docs/releases/v1.0.3.md).

## Funciones principales

- Cree y exporte perfiles VPN desde el navegador; el panel solo es accesible dentro de la VPN.
- Forme una red privada con clientes Home o permita solo Internet a los clientes Guest.
- Controle IPv4/IPv6 por cliente, consulte diagnósticos e instale o actualice mediante comandos sencillos.
- Las [Celdas](#nodo-principal-y-celdas) ofrecen puntos adicionales de entrada a la VPN y salida a Internet. Un Nodo principal permite administrar los perfiles y las rutas desde un solo panel.

[Escritorio](assets/screenshot.png) · [Móvil](assets/screenshot-mobile.png) · [Eliminación de una celda](assets/screenshot-cells.png)

## Instalación y primer acceso

El servidor necesita Linux nativo en una VPS `amd64`, `/dev/net/tun`, acceso root, un gestor de paquetes compatible y un puerto UDP entrante disponible. El instalador usa TUN, reenvío de paquetes y nftables de Linux. FreeBSD, OpenBSD, NetBSD, macOS y WSL no se admiten. Si hace falta, el instalador incorpora Docker Engine, Docker Compose v2, iproute2 y nftables desde los repositorios de la distribución. Para la próxima versión está prevista una opción de instalación con Podman sin root.

```bash
git clone https://github.com/alexsemenovru/awg-easy-3.git
cd awg-easy-3
sudo ./install.sh --lang es
```

`--lang` selecciona el idioma del instalador y el idioma inicial del panel: `en`, `ru`, `fa`, `es` o `zh-cn`. Los mensajes de Docker y del gestor de paquetes pueden permanecer en el idioma de esos programas.

En una instalación interactiva puede elegir la IPv4 pública detectada (recomendada), otra IPv4 o un dominio. Para instalaciones desatendidas, use `--host IP_PUBLICA_O_DOMINIO`; es obligatorio si no se detecta una IP pública.

Si la VPS tiene dos IPv4 públicas, `--host` puede indicar la dirección de entrada que reciben los perfiles y `--egress-ipv4` la segunda IPv4, asignada a la interfaz externa de la VPS. Los clientes usan esa segunda dirección para salir a Internet a través de este servidor.

Recomendamos **AmneziaWG 3.1** para Windows y Android. El instalador muestra la contraseña del panel, un comando de reenvío de puertos por SSH y un enlace de un solo uso. Ejecute el comando en su equipo y abra el enlace en el navegador. Puede descargar `Home_Admin.conf` para importarlo en AmneziaWG en Windows o Android, o escanear el código QR desde AmneziaWG en el teléfono. Para generar otro enlace, ejecute `sudo awg-easy-3 first-profile`.

Para importar enlaces `vpn://` puede usar **[AmneziaVPN 5.0.0.5 o posterior](https://github.com/amnezia-vpn/amnezia-client/releases)**. La aplicación para Android también está en [Google Play](https://play.google.com/store/apps/details?id=org.amnezia.vpn). Para obtener el enlace del primer perfil, ejecute `sudo awg-easy-3 export-client "Home admin"`.

Autorice el puerto UDP elegido en el firewall del proveedor, conéctese con el perfil Home y abra `http://10.8.0.1:51821` o la dirección interna que muestra el instalador.

### Si instala una [Celda](#nodo-principal-y-celdas)

En el panel del Nodo principal, pulse **Añadir [celda](#nodo-principal-y-celdas)** y copie el código de un solo uso. La instalación normal habilita automáticamente el Nodo principal.

Conéctese por SSH a la otra VPS Linux. Si Git aún no está instalado, instálelo con el gestor de paquetes del sistema y luego ejecute estos comandos.

```bash
git clone https://github.com/alexsemenovru/awg-easy-3.git
cd awg-easy-3
sudo ./install.sh --slave
```

Introduzca el código de invitación cuando se le solicite. El código no se muestra en pantalla. El instalador descarga la imagen e indica qué puertos autorizar en el firewall del proveedor.

### Añadir el panel como aplicación

Conecte un perfil VPN Home, abra el panel y use **Instalar aplicación**, **Añadir a la pantalla de inicio** o **Crear acceso directo** en el menú del navegador. El panel incluye un web-app manifest e iconos para una ventana independiente donde se admita. Esto no instala ni inicia la VPN: siguen siendo necesarios la conexión Home y el inicio de sesión. Las direcciones IPv4 e IPv6 son orígenes distintos y pueden crear aplicaciones y sesiones separadas.

La instalación automática de PWA suele requerir **HTTPS**; la dirección HTTP privada predeterminada no cumple ese requisito. Algunos navegadores permiten añadirla como aplicación de sitio o acceso directo; depende del navegador y del sistema. No se añade service worker, caché de perfiles sin conexión ni puerto público. Consulte los [requisitos de instalación](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).

## Actualización y administración

```bash
sudo awg-easy-3 update
```

Actualice con `sudo awg-easy-3 update`, no con `reinstall`: se conservan clientes, claves, contraseña y puertos, y los clientes desactivados no se activan. Volver manualmente a una versión anterior puede desactivar por completo clientes parcialmente restringidos para no reabrir una familia prohibida. Consulte las [notas de la versión](docs/releases/v0.1.3.md).

No es necesario volver a importar los perfiles. La sustitución del contenedor puede interrumpir brevemente la conexión VPN.

Al volver a ejecutarlo de forma interactiva, el instalador detecta la instalación existente y permite conservarla, desinstalarla o reinstalarla desde cero. Las dos últimas opciones requieren confirmación y eliminan permanentemente todos los clientes, claves, contraseñas y ajustes de AWG-Easy 3. Para automatización existen `--uninstall` y `--reinstall`. Solo se eliminan los servicios Compose del proyecto, sus datos y sus archivos sysctl; Docker, contenedores, imágenes, redes y reglas ajenas, así como los valores actuales de forwarding, no se modifican. Antes de eliminar o reinstalar el Nodo principal, elimine las [Celdas](#nodo-principal-y-celdas) conectadas y espere a que caduquen las invitaciones pendientes.

En systemd y OpenRC, el instalador activa una comprobación de versiones estables cinco minutos después del inicio y luego cada 24 horas. systemd usa un temporizador y OpenRC un proceso de servicio en espera; no se instala cron ni otro contenedor. Ignora versiones preliminares y no cambia nada si la versión es actual o el panel se detuvo deliberadamente. Descarga y valida la imagen antes de sustituirla, conserva clientes, claves, contraseña, puertos y ajustes, y restaura la versión anterior si falla el healthcheck. Un fallo de red deja intacta la instalación. Otros sistemas init conservan la actualización manual.

```bash
sudo awg-easy-3 help
sudo awg-easy-3 status
sudo awg-easy-3 update
sudo awg-easy-3 reset-password
sudo awg-easy-3 export-client "Home admin"
```

También están disponibles `start`, `stop`, `restart`, `settings`, `logs`, `diagnose`, `uninstall` y `reinstall` desde cualquier directorio. Gestione la comprobación al arrancar con `sudo awg-easy-3 auto-update status|enable|disable|run`; para desactivar la función predeterminada use `sudo awg-easy-3 auto-update disable`. Las [Celdas](#nodo-principal-y-celdas) siguen actualizándose automáticamente a la versión del Nodo principal, incluso después de una actualización manual. Una Celda sin conexión se actualiza al volver a conectarse.

En **Copia de la configuración** puede descargar un archivo cifrado y un archivo de clave de recuperación independiente. Para migrar a otro servidor, ejecute `sudo ./install.sh --restore /ruta/configuracion.awgbackup /ruta/clave.txt` con las rutas absolutas de ambos archivos. Se recuperan los perfiles, los ajustes y el control de las [Celdas](#nodo-principal-y-celdas). Para volver a conectar las [Celdas](#nodo-principal-y-celdas), use la copia más reciente que hayan confirmado. Consulte la [guía de restauración (en ruso)](docs/INSTALLATION_RESTORE_20261106.ru.md).

## Funciones técnicas

- Perfiles AWG 3.1 como archivos `.conf` y códigos QR para AmneziaWG, con enlaces `vpn://` para AmneziaVPN.
- Modo Home con acceso al panel y a otros clientes Home; modo Guest con acceso únicamente a Internet.
- Permisos IPv4/IPv6 independientes en Ajustes de acceso, sin volver a importar el perfil.
- Estado de handshake reciente, velocidades medias por intervalo, handshake y endpoint, sin historial de tráfico.
- Para cada perfil nuevo, el panel genera una clave `PresharedKey` (PSK) aleatoria e independiente de 256 bits con `awg genpsk`. Esta clave añade un secreto simétrico. El panel aún no admite el intercambio poscuántico de claves. Mantén en secreto el archivo `.conf`, el código QR y el enlace `vpn://`.
- DNS AdGuard predeterminado: `94.140.14.14`, `94.140.15.15`, `2a10:50c0::ad1:ff` y `2a10:50c0::ad2:ff`.
- IPv6 automático mediante ULA y NAT66 limitado cuando el VPS dispone de IPv6.
- Descubrimiento mDNS y UPnP/SSDP solo para Home. UPnP IGD, NAT-PMP, PCP y cualquier apertura automática de puertos no se admiten de forma intencionada. La visibilidad depende de que la aplicación cliente admita multicast en la interfaz VPN.
- Panel disponible solo dentro de la VPN en `http://10.8.0.1:51821` y en su dirección IPv6 interna cuando esté disponible. Opcionalmente admite códigos TOTP de una aplicación: solo contraseña (predeterminado), contraseña y código, o solo código. Este último no constituye por sí solo una autenticación de dos factores. `reset-password` por SSH desactiva los códigos y cierra todas las sesiones.
- Tabla nftables dedicada y reglas `awg0` limitadas; no se limpia la configuración ajena.
- Las actualizaciones desde 0.1.2 conservan los clientes. No se admiten la migración desde AWG-Easy 2.x ni el uso de WireGuard estándar.

### Ajustes de acceso del cliente

Abra **Ajustes de acceso** para permitir IPv4 e IPv6 por separado. Desactivar ambos desactiva al cliente; el modo sigue visible con la sección cerrada. Home/Guest es independiente. Los permisos se aplican en ambos sentidos dentro de la VPN, incluidas conexiones existentes, sin cambiar claves, perfiles, direcciones, DNS ni rutas. Se protegen la conexión actual al panel y el último cliente Home permitido; los enlaces internos IPv4/IPv6 están en Permisos de tráfico VPN.

**IPv6-only puede dejar de resolver nombres:** AmneziaVPN puede usar solo sus campos DNS IPv4 aunque el perfil incluya DNS IPv6. El acceso directo a una dirección IPv6 puede seguir funcionando; activar IPv4 restablece el acceso a DNS IPv4. Para usar solo IPv6 recomendamos AmneziaWG, que usa los DNS IPv6 definidos en el archivo `.conf`. No hay excepciones DNS, NAT64, WARP ni desvío a una conexión directa. El panel no controla tráfico excluido por el enrutamiento selectivo del cliente; desactive esos filtros para las pruebas básicas. El relay de descubrimiento usa IPv4 y excluye clientes con IPv4 bloqueado.

### Filtrado GeoIP

Los ajustes de acceso de cada cliente permiten desactivar el filtro, bloquear países seleccionados o permitir solo esos países. Introduzca nombres en el idioma del panel o códigos de dos letras, separados por comas, y guarde. No hace falta volver a importar el perfil VPN.

Se filtran rangos IP, no dominios: nftables comprueba IPv4 e IPv6 en ambas direcciones VPN ↔ internet, incluidas las conexiones establecidas. El acceso Home al panel y a otros clientes Home no cambia. Las aplicaciones excluidas de la VPN quedan fuera del filtro; no hay cambio automático a conexión directa. Si el tráfico necesita otra ruta, manténgalo dentro de la VPN y use la configuración de salida por países para enviarlo a través de una [Celda](#nodo-principal-y-celdas). El país de una IP no garantiza la nacionalidad del servicio, la precisión ni evitar la detección de VPN. Las consultas a un DNS externo también pueden bloquearse.

[DB-IP Country Lite](https://db-ip.com/db/download/ip-to-country-lite) se descarga y actualiza automáticamente. Si falla la actualización, se conserva la base anterior; sin una base utilizable, un filtro activo deniega el acceso a internet. El panel muestra su estado. Véase el [informe técnico y de pruebas](docs/GEOIP_DATABASE.md).

**Volver a una versión anterior:** activar GeoIP por primera vez cambia los datos al formato v2, aunque después se desactive. La versión 0.1.5 no puede leerlo. Conserve una copia protegida de los datos antes de activarlo; después no basta con restaurar la imagen anterior.

### Diagnóstico de conexión

«Conexión reciente» indica un handshake en los últimos 150 segundos, no garantiza que el dispositivo siga conectado. Las velocidades son promedios por intervalo en bits/s: ↓ enviado al cliente, ↑ recibido del cliente. Los contadores pueden incluir tráfico de control; enviar no confirma la entrega. La primera muestra indica «Midiendo…»; un error o timeout muestra datos no disponibles, no velocidades antiguas. El intervalo real se muestra en los detalles de diagnóstico.

## Nodo principal y Celdas

### ¿Cómo se comparan los Nodos y las Celdas con la Cascada de Amnezia?

La Cascada de Amnezia proporciona una dirección adicional para conectarse a un servidor VPN existente y conserva su IP de salida. [Cómo funciona la Cascada](https://wiki.amnezia.host/cascade)

En AWG‑Easy 3, una Celda puede aceptar conexiones VPN y servir como salida a Internet. Por ejemplo, dos usuarios pueden conectarse a la misma Celda y salir a Internet a través de servidores distintos. En el sistema de Nodos y Celdas, que empezamos a desarrollar el 14 de septiembre de 2026, el propietario gestiona los perfiles y las rutas desde un único panel.

### Cómo configurar tu propia red

Puedes desplegar el Nodo principal y las Celdas en VPS con Linux de los proveedores que elijas. Al crear un perfil, puedes elegir por separado **a qué servidor se conecta el usuario** y **por qué servidor sale a Internet**. Desde el panel puedes cambiar la salida de un perfil que ya hayas entregado.

Si una parte del tráfico necesita otra salida, se puede crear una regla GeoIP por perfil. La regla puede abarcar varios países con una misma salida. El resto del tráfico usa la salida predeterminada del perfil.

### Acceso de las celdas y puertos en v1.0.3

Conviene comprobar que todas las Celdas se hayan actualizado a v1.0.3 mientras el Nodo principal siga usando los puertos actuales. Si se pierde la conexión, la Celda puede detectar una versión más reciente mediante un registro firmado en la DHT pública. Son visibles la IPv4 pública, el puerto UDP, la versión, el tipo de transporte, las claves públicas de firma y el período de validez. Los comandos y la confirmación de inicio viajan por AWG. Las Celdas que se salten esta transición podrían necesitar una actualización manual.

Sin celdas ni invitaciones vigentes, el panel sigue disponible y los servicios de las celdas dejan de escuchar en la red. Se activan al emitir una invitación. Los permisos del cortafuegos pueden permanecer. El registro, el control y los datos necesitan puertos UDP adicionales. El descubrimiento y la retransmisión utilizan UDP y TCP. Los números dependen de la instalación.

Se puede cancelar una invitación sin usar. **Eliminar celda** desactiva los perfiles afectados y espera la confirmación de la celda. Si el servidor ya no existe, **Revocar en el nodo principal** corta el acceso sin esperar su respuesta. Esta acción no borra el contenedor remoto ni sus perfiles locales. Para volver a conectarse se necesita otra invitación.

## Opciones de instalación y conflictos

Sin `--port` ni `AWG_PORT`, una instalación limpia prueba primero el puerto UDP `443`. Si está ocupado, el instalador elige un puerto UDP libre al azar entre **20000–60000**, excluyendo `51820`. Comprueba sockets del sistema y puertos publicados por Docker, muestra el puerto elegido y lo incluye en los perfiles. Autorícelo en el firewall del VPS/proveedor. Las actualizaciones conservan el puerto guardado; una reinstalación limpia vuelve a elegirlo salvo que se indique explícitamente. Esto no garantiza evitar la detección de VPN o el bloqueo de IP.

También puede usar `--port`, `--panel-port` y `--lang en|ru|fa|es|zh-cn`. Si el puerto TCP predeterminado del panel está ocupado, el modo interactivo propone el siguiente libre; un puerto indicado explícitamente produce un error y nunca se cambia en silencio. Se admiten APT, DNF, YUM, Zypper, Pacman y APK. En NixOS, el instalador muestra un módulo declarativo y una orden `nixos-rebuild` limitada a un solo trabajo, sin editar automáticamente `configuration.nix`. El puerto del panel permanece privado aunque se cambie. El instalador muestra una vez la contraseña y el primer enlace Home. Importe el enlace en AmneziaVPN y abra `http://10.8.0.1:51821`.

## Compatibilidad y pruebas de campo

**Servidores con varias IP públicas.** La compilación incluida de
`amneziawg-go` conserva la IP de destino al dividir paquetes UDP GRO para
responder desde la misma dirección. Si llegan paquetes pero no se completa el
handshake, compare las IP de entrada y salida. Una ruta con `src <IP-de-entrada>`
es solo una solución temporal: cambia la IP de origen preferida para todo el
servidor. La ausencia de handshakes de clientes inactivos no justifica reiniciar
el contenedor.

Estos perfiles requieren un cliente AWG 3.x; WireGuard convencional y clientes AWG antiguos no son compatibles. AWG-Easy 3 es independiente de los proyectos cliente.

- **Windows:** [AmneziaWG 3.1.0 o posterior](https://github.com/amnezia-vpn/amneziawg-windows-client/releases). Se verificaron la importación de `.conf` y la conexión por IPv4 e IPv6 con un perfil del panel.
- **Android:** [AmneziaWG v3.1.20260814 o posterior](https://github.com/amnezia-vpn/amneziawg-android/releases). Se verificaron la importación de `.conf`, la conexión y el acceso al panel por IPv4 e IPv6 en un Honor 50.
- **Opción avanzada:** [Mihomo 1.19.30](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.30) implementa AWG 3.0/3.1. Requiere un YAML adecuado con `amnezia-wg-option.version: 3`; no todas las interfaces gráficas incluyen ese motor.

Los nombres de archivo `.conf` se transliteran a ASCII. Por ejemplo, el perfil «Миша» se descarga como `Misha.conf`.

**AmneziaVPN 5.0.2.1 en Android:** la prueba comparativa en Honor 50 mostró un tiempo de espera al abrir el panel IPv6, mientras que el mismo perfil funcionó con AmneziaWG. Su [procesamiento de rutas Android](https://github.com/amnezia-vpn/amnezia-client/blob/5.0.2.1/client/android/protocolApi/src/main/kotlin/ProtocolConfig.kt) sustituye `::/0` por `2000::/3`, excluyendo la dirección ULA interna incluso en modo Todos los sitios. Use el panel IPv4 o la alternativa Android verificada. No se generaliza a todas las versiones/plataformas. Internet, DNS, servicios Home y descubrimiento requieren pruebas independientes.

Pruebas de campo anteriores, hasta **0.1.3** inclusive. Añade permisos IPv4/IPv6 por cliente y Ajustes de acceso plegables. Además de Ubuntu/systemd, ya se probaron la instalación, migración y reinicios en un VPS real con Alpine/OpenRC. Los últimos cambios de interfaz se probaron localmente tras eliminar el VPS. Consulte las [notas de la versión](docs/releases/v0.1.3.md) y el [informe de Alpine (en ruso)](docs/VPS_TEST_2026-08-31.ru.md).

AWG 3.1, Docker, la importación en AmneziaVPN para Android, IPv4/IPv6, el aislamiento Home/Guest y la revocación de perfiles ya se validaron en un VPS. La retransmisión Home del servidor y la reescritura de direcciones SSDP también se validaron entre dos peers reales; la visibilidad final depende del soporte multicast de la aplicación cliente sobre la interfaz VPN.

## Filosofía de diseño

**Protección contra la hipocresía autoritaria** — «Защита от чертей» en el original ruso — es el nombre deliberadamente provocador y satírico del tema LGBTQ+/Pride. Critica la hipocresía de apoyar públicamente a un régimen autoritario y su censura de Internet mientras se buscan en privado herramientas para saltarse esas mismas restricciones.

Los colores Pride y las referencias LGBTQ+ expresan los valores del desarrollador y la identidad cultural del proyecto. El arcoíris se queda: quienes respaldan el autoritarismo o rechazan a las personas LGBTQ+ deciden por sí mismos si quieren utilizar el panel. Esa incomodidad y esa autoselección voluntaria son intencionadas; el diseño va más allá de la decoración.

El software sigue técnicamente disponible para todo el mundo. El tema no comprueba creencias, autentica usuarios, filtra tráfico ni controla el acceso. El fondo Pride distintivo se ve a través de los paneles translúcidos inspirados en Fluent y Aero.

## Licencia y atribución

El trabajo aún no publicado y los próximos pasos se documentan en [DEVELOPMENT.ru.md](DEVELOPMENT.ru.md) (en ruso); todavía no forman parte de la versión pública.

El material adaptado heredado se distribuye bajo **CC BY-NC-SA 4.0**. Consulte [LICENSE](LICENSE), [NOTICE](NOTICE) y [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Este proyecto no está afiliado ni respaldado por AmneziaVPN.
