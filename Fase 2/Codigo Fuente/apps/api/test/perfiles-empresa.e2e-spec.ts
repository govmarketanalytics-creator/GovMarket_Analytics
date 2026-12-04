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

describe('Perfil de oportunidades por empresa (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let empresaAId: string;
  let empresaBId: string;
  let administradorId: string;
  let analistaId: string;
  let usuarioExternoId: string;
  let tokenAdministrador: string;
  let tokenAnalista: string;
  let tokenUsuarioExterno: string;

  const identificador = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const cuerpoRutBase = 70000000 + Math.floor(Math.random() * 8_000_000);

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
      [construirRut(cuerpoRutBase), 'Empresa Perfil de Oportunidades A SpA'],
    )) as Array<{ id: string }>;

    empresaAId = empresaA.id;

    const [empresaB] = (await dataSource.query(
      `
        INSERT INTO empresas (rut, razon_social)
        VALUES ($1, $2)
        RETURNING id
      `,
      [
        construirRut(cuerpoRutBase + 1),
        'Empresa Perfil de Oportunidades B SpA',
      ],
    )) as Array<{ id: string }>;

    empresaBId = empresaB.id;

    const [administrador] = (await dataSource.query(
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
        `administrador-perfil-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Administrador',
        'Perfil',
      ],
    )) as Array<{ id: string }>;

    administradorId = administrador.id;

    const [analista] = (await dataSource.query(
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
        `analista-perfil-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Analista',
        'Perfil',
      ],
    )) as Array<{ id: string }>;

    analistaId = analista.id;

    const [usuarioExterno] = (await dataSource.query(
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
        `externo-perfil-${identificador}@example.com`,
        'hash-e2e-no-utilizado',
        'Usuario',
        'Externo',
      ],
    )) as Array<{ id: string }>;

    usuarioExternoId = usuarioExterno.id;

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, 'administrador', true)
      `,
      [empresaAId, administradorId],
    );

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, 'analista_comercial', true)
      `,
      [empresaAId, analistaId],
    );

    await dataSource.query(
      `
        INSERT INTO membresias_empresa (
          empresa_id,
          usuario_id,
          rol,
          activa
        )
        VALUES ($1, $2, 'analista_comercial', true)
      `,
      [empresaBId, usuarioExternoId],
    );

    tokenAdministrador = await jwtService.signAsync({
      sub: administradorId,
      email: `administrador-perfil-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenAnalista = await jwtService.signAsync({
      sub: analistaId,
      email: `analista-perfil-${identificador}@example.com`,
      esSuperadministrador: false,
    });

    tokenUsuarioExterno = await jwtService.signAsync({
      sub: usuarioExternoId,
      email: `externo-perfil-${identificador}@example.com`,
      esSuperadministrador: false,
    });
  });

  beforeEach(async () => {
    if (dataSource?.isInitialized && empresaAId) {
      await dataSource.query(
        `
          DELETE FROM perfiles_empresa
          WHERE empresa_id = $1
        `,
        [empresaAId],
      );
    }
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

      if (administradorId && analistaId && usuarioExternoId) {
        await dataSource.query(
          `
            DELETE FROM usuarios
            WHERE id = ANY($1::uuid[])
          `,
          [[administradorId, analistaId, usuarioExternoId]],
        );
      }
    }

    await app?.close();
  });

  it('/perfil exige autenticacion', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/perfil`)
      .expect(401);
  });

  it('/perfil impide acceder desde otra empresa', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenUsuarioExterno}`)
      .expect(403);
  });

  it('/perfil responde 404 cuando todavía no existe', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .expect(404);
  });

  it('permite configurar el perfil y consultar oportunidades en Gratuito, sin invitar usuarios', async () => {
    const plan = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/plan`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .expect(200);

    expect(plan.body).toMatchObject({
      empresaId: empresaAId,
      plan: 'gratuito',
      premiumVigente: false,
    });

    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/plan`)
      .set('Authorization', `Bearer ${tokenUsuarioExterno}`)
      .expect(403);

    await request(app.getHttpServer())
      .put(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .send({ palabrasClave: ['cloud'] })
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/oportunidades`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .expect(200);

    const invitacion = await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaAId}/usuarios`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .send({
        email: `invitado-perfil-${identificador}@example.com`,
        password: 'ClaveTemporalE2E-2026',
        nombres: 'Invitado',
        apellidoPaterno: 'Prueba',
        rol: 'analista_comercial',
      })
      .expect(403);

    expect(invitacion.body.code).toBe('PLAN_PREMIUM_REQUERIDO');
  });

  it('/perfil impide que un analista lo modifique', async () => {
    await request(app.getHttpServer())
      .put(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAnalista}`)
      .send({
        palabrasClave: ['cloud'],
      })
      .expect(403);
  });

  it('/perfil rechaza un rango de montos inválido', async () => {
    const response = await request(app.getHttpServer())
      .put(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .send({
        palabrasClave: ['cloud'],
        montoMinimo: 50_000_000,
        montoMaximo: 1_000_000,
      })
      .expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
    });
  });

  it('crea, consulta y actualiza un único perfil por empresa', async () => {
    const crearResponse = await request(app.getHttpServer())
      .put(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .send({
        palabrasClave: ['Cloud', 'ciberseguridad', 'cloud'],
        codigosCategoria: ['43211500', '43211500'],
        regiones: ['Region Metropolitana'],
        montoMinimo: 1_000_000,
        montoMaximo: 50_000_000,
        incluirSinMonto: false,
        activo: true,
      })
      .expect(200);

    expect(crearResponse.body).toMatchObject({
      empresaId: empresaAId,
      palabrasClave: ['cloud', 'ciberseguridad'],
      codigosCategoria: ['43211500'],
      regiones: ['Region Metropolitana'],
      montoMinimo: 1_000_000,
      montoMaximo: 50_000_000,
      incluirSinMonto: false,
      activo: true,
    });

    const perfilId = crearResponse.body.id as string;

    const consultarResponse = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAnalista}`)
      .expect(200);

    expect(consultarResponse.body.id).toBe(perfilId);
    expect(consultarResponse.body.palabrasClave).toEqual([
      'cloud',
      'ciberseguridad',
    ]);

    const actualizarResponse = await request(app.getHttpServer())
      .put(`/api/v1/empresas/${empresaAId}/perfil`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .send({
        palabrasClave: ['monitoreo', 'observabilidad'],
        codigosCategoria: ['81111800'],
        regiones: ['Region de Valparaiso'],
        montoMinimo: null,
        montoMaximo: 100_000_000,
        incluirSinMonto: true,
        activo: true,
      })
      .expect(200);

    expect(actualizarResponse.body).toMatchObject({
      id: perfilId,
      empresaId: empresaAId,
      palabrasClave: ['monitoreo', 'observabilidad'],
      codigosCategoria: ['81111800'],
      regiones: ['Region de Valparaiso'],
      montoMinimo: null,
      montoMaximo: 100_000_000,
      incluirSinMonto: true,
      activo: true,
    });

    const [conteo] = (await dataSource.query(
      `
        SELECT COUNT(*)::int AS cantidad
        FROM perfiles_empresa
        WHERE empresa_id = $1
      `,
      [empresaAId],
    )) as Array<{ cantidad: number }>;

    expect(conteo.cantidad).toBe(1);
  });
});
