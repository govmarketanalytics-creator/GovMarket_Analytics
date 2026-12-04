# GovMarket Analytics - Web

Frontend de GovMarket Analytics, desarrollado con React, TypeScript y Vite.

## Desarrollo local

Desde la raíz del repositorio, inicia la API con `npm run start:dev --workspace=apps/api`.

En otra ventana de CMD, inicia la web con `npm run dev --workspace=apps/web`.

Abre http://localhost:5173/.

## Funciones actuales

- Comprueba el estado de la API y la base de datos.
- Permite iniciar sesión, consultar el perfil y cerrar sesión.
- Conserva la sesión en memoria; al recargar la página hay que ingresar nuevamente.

## Compilación

Ejecuta `npm run build --workspace=apps/web`.

En desarrollo, Vite dirige las solicitudes `/api` a `http://localhost:3000`.