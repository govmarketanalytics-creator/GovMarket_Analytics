# GovMarket Analytics

Plataforma SaaS multiempresa para analizar información de Mercado Público,
detectar oportunidades TI y generar recomendaciones comerciales.

## Arquitectura inicial

- `apps/web`: aplicación web.
- `apps/api`: backend y API interna.
- `apps/ingestion`: descarga y procesamiento de Mercado Público.
- `packages`: componentes y tipos compartidos.
- `docs`: documentación técnica.

## Base de datos

PostgreSQL 17 con aislamiento de información privada mediante `empresa_id`.

## Estado

Proyecto en configuración inicial del entorno de desarrollo.
