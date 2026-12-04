import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

describe('GovMarket Analytics API (e2e)', () => {
  let app: INestApplication;
  let tokenSuperadministrador: string;
  let tokenUsuarioNormal: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    const jwtService = app.get(JwtService);

    tokenSuperadministrador = await jwtService.signAsync({
      sub: '00000000-0000-4000-8000-000000000001',
      email: 'superadmin-e2e@example.com',
      esSuperadministrador: true,
    });

    tokenUsuarioNormal = await jwtService.signAsync({
      sub: '00000000-0000-4000-8000-000000000002',
      email: 'usuario-e2e@example.com',
      esSuperadministrador: false,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('/ (GET)', async () => {
    await request(app.getHttpServer())
      .get('/api/v1')
      .expect(200)
      .expect('Hello World!');
  });

  it('/health (GET)', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'govmarket-analytics-api',
      database: 'connected',
    });

    expect(response.body.timestamp).toEqual(expect.any(String));
  });

  it('/auth/login (POST) rechaza datos inválidos', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: 'correo-invalido',
        password: '123',
      })
      .expect(400);

    expect(response.body).toMatchObject({
      error: 'Bad Request',
      statusCode: 400,
    });
  });

  it('/auth/login (POST) rechaza credenciales inexistentes', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: 'usuario-inexistente-e2e@example.com',
        password: 'ClaveTemporal123',
      })
      .expect(401);

    expect(response.body).toMatchObject({
      message: 'Credenciales inválidas',
      error: 'Unauthorized',
      statusCode: 401,
    });
  });

  it('/empresas (GET) exige autenticación', async () => {
    await request(app.getHttpServer()).get('/api/v1/empresas').expect(401);
  });

  it('/empresas (GET) rechaza usuarios normales', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/empresas')
      .set('Authorization', `Bearer ${tokenUsuarioNormal}`)
      .expect(403);

    expect(response.body).toMatchObject({
      message: 'Se requieren permisos de superadministrador',
      error: 'Forbidden',
      statusCode: 403,
    });
  });

  it('/empresas (GET) permite al superadministrador', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/empresas')
      .set('Authorization', `Bearer ${tokenSuperadministrador}`)
      .expect(200);

    expect(Array.isArray(response.body)).toBe(true);
  });

  it('/empresas (POST) rechaza un RUT inválido', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/empresas')
      .set('Authorization', `Bearer ${tokenSuperadministrador}`)
      .send({
        rut: '12.345.678-9',
        razonSocial: 'Empresa de Prueba',
      })
      .expect(400);

    expect(response.body).toMatchObject({
      error: 'Bad Request',
      statusCode: 400,
    });
  });
  it('/empresas/:empresaId/usuarios (POST) exige autenticación', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/empresas/00000000-0000-4000-8000-000000000099/usuarios')
      .expect(401);
  });

  it('/empresas/:empresaId/usuarios (POST) rechaza usuario normal', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/empresas/00000000-0000-4000-8000-000000000099/usuarios')
      .set('Authorization', `Bearer ${tokenUsuarioNormal}`)
      .expect(403);
  });

  it('/empresas/:empresaId/usuarios (POST) valida los datos', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/empresas/00000000-0000-4000-8000-000000000099/usuarios')
      .set('Authorization', `Bearer ${tokenSuperadministrador}`)
      .send({
        email: 'correo-invalido',
        password: '123',
        nombres: '',
        apellidoPaterno: '',
        rol: 'rol_invalido',
      })
      .expect(400);

    expect(response.body).toMatchObject({
      error: 'Bad Request',
      statusCode: 400,
    });
  });

  it('/empresas/:empresaId/usuarios (POST) exige empresa existente', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/empresas/00000000-0000-4000-8000-000000000099/usuarios')
      .set('Authorization', `Bearer ${tokenSuperadministrador}`)
      .send({
        email: 'usuario-e2e@example.com',
        password: 'ClaveTemporalE2E-2026',
        nombres: 'Usuario',
        apellidoPaterno: 'Prueba',
        rol: 'administrador',
      })
      .expect(404);

    expect(response.body).toMatchObject({
      message: 'La empresa indicada no existe',
      error: 'Not Found',
      statusCode: 404,
    });
  });
});
