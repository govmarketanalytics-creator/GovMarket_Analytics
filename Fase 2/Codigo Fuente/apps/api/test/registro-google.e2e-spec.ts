import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { OAuth2Client, type LoginTicket } from 'google-auth-library';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterEach, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

describe('Registro automático con Google (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  const clientIdAnterior = process.env.GOOGLE_CLIENT_ID;

  beforeAll(async () => {
    process.env.GOOGLE_CLIENT_ID ||= 'cliente-e2e.apps.googleusercontent.com';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get(DataSource);
  });

  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    if (clientIdAnterior === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = clientIdAnterior;
  });

  it('registra un Gmail nuevo una sola vez y no le concede acceso a empresas', async () => {
    const email = `registro-${Date.now()}-${Math.random().toString(36).slice(2)}@gmail.com`;
    const googleSub = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        sub: googleSub,
        email,
        email_verified: true,
        given_name: 'Cuenta',
        family_name: 'Gratuita',
      }),
    } as unknown as LoginTicket);

    try {
      const primerAcceso = await request(app.getHttpServer())
        .post('/api/v1/auth/google')
        .send({ credential: 'token-google-simulado-para-prueba-e2e-de-registro-automatico' })
        .expect(200);

      const token = primerAcceso.body.accessToken as string;

      const perfil = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(perfil.body).toMatchObject({
        email,
        nombres: 'Cuenta',
        apellidoPaterno: 'Gratuita',
        correoVerificado: true,
        esSuperadministrador: false,
        estado: 'activo',
      });

      const usuarioId = perfil.body.id as string;
      const [fila] = await dataSource.query<
        { password_hash: string | null; google_sub: string }[]
      >('SELECT password_hash, google_sub FROM usuarios WHERE id = $1', [
        usuarioId,
      ]);
      expect(fila).toMatchObject({
        password_hash: null,
        google_sub: googleSub,
      });

      const segundoAcceso = await request(app.getHttpServer())
        .post('/api/v1/auth/google')
        .send({ credential: 'token-google-simulado-para-prueba-e2e-de-registro-automatico' })
        .expect(200);

      const segundoPerfil = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set(
          'Authorization',
          `Bearer ${segundoAcceso.body.accessToken as string}`,
        )
        .expect(200);

      expect(segundoPerfil.body.id).toBe(usuarioId);

      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email, password: 'ClaveTemporalE2E-2026' })
        .expect(401);

      await request(app.getHttpServer())
        .get('/api/v1/empresas')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    } finally {
      await dataSource.query('DELETE FROM usuarios WHERE google_sub = $1', [
        googleSub,
      ]);
    }
  });
});
