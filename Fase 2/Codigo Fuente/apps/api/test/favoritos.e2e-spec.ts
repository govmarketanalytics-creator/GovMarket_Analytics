import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

function calcularDigitoVerificador(cuerpo: string): string {
  let suma = 0;
  let multiplicador = 2;

  for (let posicion = cuerpo.length - 1; posicion >= 0; posicion -= 1) {
    suma += Number(cuerpo[posicion]) * multiplicador;
    multiplicador = multiplicador === 7 ? 2 : multiplicador + 1;
  }

  const resultado = 11 - (suma % 11);

  return resultado === 11 ? '0' : resultado === 10 ? 'K' : String(resultado);
}

function construirRut(cuerpo: number): string {
  const cuerpoTexto = String(cuerpo);

  return `${cuerpoTexto}-${calcularDigitoVerificador(cuerpoTexto)}`;
}

describe('Favoritos de licitaciones por empresa (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let tokenUsuarioA: string;
  let tokenUsuarioB: string;
  let empresaAId: string;
  let empresaBId: string;
  let usuarioAId: string;
  let usuarioBId: string;
  let licitacionId: string;

  const identificador = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const cuerpoRutBase = 90000000 + (Date.now() % 9000000);
  const rutEmpresaA = construirRut(cuerpoRutBase);
  const rutEmpresaB = construirRut(cuerpoRutBase + 1);
  const codigoLicitacion = `9902-${identificador}-L126`;
  const codigoInexistente = `9903-${identificador}-L126`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);
    const jwtService = app.get(JwtService);

    const [empresaA] = (await dataSource.query(
      `
        INSERT INTO empresas (rut, razon_social)
        VALUES ($1, $2)
        RETURNING id
      `,
      [rutEmpresaA, 'Empresa Favoritos A SpA'],
    )) as Array<{ id: string }>;

    empresaAId = empresaA.id;

    // Las pruebas existentes de favoritos requieren una suscripción de prueba vigente.
    await dataSource.query(
      `INSERT INTO suscripciones_empresa
        (empresa_id, plan, estado, vigente_desde, vigente_hasta)
       VALUES ($1, 'empresa', 'activa', now() - interval '1 day', now() + interval '30 days')`,
      [empresaAId],
    );

    const [empresaB] = (await dataSource.query(
      `
        INSERT INTO empresas (rut, razon_social)
        VALUES ($1, $2)
        RETURNING id
      `,
      [rutEmpresaB, 'Empresa Favoritos B SpA'],
    )) as Array<{ id: string }>;

    empresaBId = empresaB.id;

    const [usuarioA] = (await dataSource.query(
      `
        INSERT INTO usuarios (
          email,
          password_hash,
          nombres,
          apellido_paterno
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `,
      [
        `favoritos-a-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Usuario',
        'FavoritosA',
      ],
    )) as Array<{ id: string }>;

    usuarioAId = usuarioA.id;

    const [usuarioB] = (await dataSource.query(
      `
        INSERT INTO usuarios (
          email,
          password_hash,
          nombres,
          apellido_paterno
        )
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `,
      [
        `favoritos-b-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Usuario',
        'FavoritosB',
      ],
    )) as Array<{ id: string }>;

    usuarioBId = usuarioB.id;

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, $3, true)
      `,
      [empresaAId, usuarioAId, 'analista_comercial'],
    );

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, $3, true)
      `,
      [empresaBId, usuarioBId, 'analista_comercial'],
    );

    const [licitacion] = (await dataSource.query(
      `
        INSERT INTO licitaciones (
          codigo_externo,
          nombre,
          descripcion,
          codigo_estado,
          estado,
          fecha_publicacion,
          fecha_cierre,
          codigo_organismo,
          nombre_organismo,
          region_unidad,
          datos_origen
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11::jsonb
        )
        RETURNING id
      `,
      [
        codigoLicitacion,
        'Servicio tecnológico para prueba de favoritos',
        'Licitación temporal utilizada en pruebas E2E',
        5,
        'Publicada',
        '2026-09-11T12:00:00.000Z',
        '2026-09-30T15:00:00.000Z',
        `ORG-FAVORITOS-${identificador}`,
        'Organismo de Pruebas de Favoritos',
        'Region Metropolitana',
        JSON.stringify({
          campoPrivado: 'este contenido no debe exponerse',
        }),
      ],
    )) as Array<{ id: string }>;

    licitacionId = licitacion.id;

    tokenUsuarioA = await jwtService.signAsync({
      sub: usuarioAId,
      email: `favoritos-a-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenUsuarioB = await jwtService.signAsync({
      sub: usuarioBId,
      email: `favoritos-b-${identificador}@example.com`,
      esSuperadministrador: false,
    });
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      if (empresaAId && empresaBId) {
        await dataSource.query(
          `
            DELETE FROM empresas
            WHERE id = ANY($1::uuid[])
          `,
          [[empresaAId, empresaBId]],
        );
      }

      if (usuarioAId && usuarioBId) {
        await dataSource.query(
          `
            DELETE FROM usuarios
            WHERE id = ANY($1::uuid[])
          `,
          [[usuarioAId, usuarioBId]],
        );
      }

      if (licitacionId) {
        await dataSource.query(
          `
            DELETE FROM licitaciones
            WHERE id = $1
          `,
          [licitacionId],
        );
      }
    }

    await app?.close();
  });

  it('/favoritos exige autenticacion', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/favoritos`)
      .expect(401);
  });

  it('/favoritos impide acceder a favoritos de otra empresa', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/favoritos`)
      .set('Authorization', `Bearer ${tokenUsuarioB}`)
      .expect(403);
  });

  it('mantiene gratuito por defecto y bloquea favoritos sin Premium', async () => {
    const plan = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaBId}/plan`)
      .set('Authorization', `Bearer ${tokenUsuarioB}`)
      .expect(200);

    expect(plan.body).toMatchObject({
      plan: 'gratuito',
      premiumVigente: false,
    });

    const favoritos = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaBId}/favoritos`)
      .set('Authorization', `Bearer ${tokenUsuarioB}`)
      .expect(403);

    expect(favoritos.body.code).toBe('PLAN_PREMIUM_REQUERIDO');
  });

  it('bloquea favoritos cuando la suscripción ya venció', async () => {
    await dataSource.query(
      `UPDATE suscripciones_empresa SET vigente_desde = now() - interval '30 days',
       vigente_hasta = now() - interval '1 day' WHERE empresa_id = $1`,
      [empresaAId],
    );

    try {
      const favoritos = await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}/favoritos`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .expect(403);

      expect(favoritos.body.code).toBe('PLAN_PREMIUM_REQUERIDO');
    } finally {
      await dataSource.query(
        `UPDATE suscripciones_empresa SET vigente_desde = now() - interval '1 day',
         vigente_hasta = now() + interval '30 days' WHERE empresa_id = $1`,
        [empresaAId],
      );
    }
  });

  it('bloquea favoritos cuando la suscripción está cancelada', async () => {
    await dataSource.query(
      `UPDATE suscripciones_empresa SET estado = 'cancelada' WHERE empresa_id = $1`,
      [empresaAId],
    );

    try {
      await request(app.getHttpServer())
        .get(`/api/v1/empresas/${empresaAId}/favoritos`)
        .set('Authorization', `Bearer ${tokenUsuarioA}`)
        .expect(403);
    } finally {
      await dataSource.query(
        `UPDATE suscripciones_empresa SET estado = 'activa' WHERE empresa_id = $1`,
        [empresaAId],
      );
    }
  });

  it('/favoritos rechaza una licitacion inexistente', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/favoritos/${codigoInexistente}`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(404);
  });

  it('agrega, lista y elimina una licitacion favorita', async () => {
    const agregarResponse = await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/favoritos/${codigoLicitacion}`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(201);

    expect(agregarResponse.body).toMatchObject({
      empresaId: empresaAId,
      agregadaPorUsuarioId: usuarioAId,
      licitacion: {
        codigoExterno: codigoLicitacion,
        nombre: 'Servicio tecnológico para prueba de favoritos',
      },
    });

    expect(agregarResponse.body.licitacion).not.toHaveProperty('datosOrigen');

    const duplicadoResponse = await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/favoritos/${codigoLicitacion}`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(409);

    expect(duplicadoResponse.body).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
    });

    const listarResponse = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/favoritos`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(200);

    expect(listarResponse.body.total).toBe(1);
    expect(listarResponse.body.datos).toHaveLength(1);
    expect(listarResponse.body.datos[0].licitacion.codigoExterno).toBe(
      codigoLicitacion,
    );
    expect(listarResponse.body.datos[0].licitacion).not.toHaveProperty(
      'datosOrigen',
    );

    await request(app.getHttpServer())
      .delete(`/api/v1/empresas/${empresaAId}/favoritos/${codigoLicitacion}`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(204);

    const listarVacioResponse = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/favoritos`)
      .set('Authorization', `Bearer ${tokenUsuarioA}`)
      .expect(200);

    expect(listarVacioResponse.body).toMatchObject({
      datos: [],
      total: 0,
    });
  });
});
