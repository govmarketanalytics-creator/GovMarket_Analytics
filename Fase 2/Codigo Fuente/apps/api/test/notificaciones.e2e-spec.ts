import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { NotificacionesService } from '../src/notificaciones/notificaciones.service';

describe('Centro de notificaciones (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let notificacionesService: NotificacionesService;
  let token: string;
  let empresaId: string;
  let codigoFantasma: string | undefined;

  const identificador = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const email = `notificaciones-${identificador}@example.com`;
  const razonSocial = `Empresa Notificaciones ${identificador}`;

  beforeAll(async () => {
    const modulo: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);
    notificacionesService = app.get(NotificacionesService);
    const jwtService = app.get(JwtService);
    const [usuario] = (await dataSource.query(
      `INSERT INTO usuarios (
        email, google_sub, nombres, apellido_paterno, correo_verificado
      ) VALUES ($1, $2, 'Usuario', 'Notificaciones', true) RETURNING id`,
      [email, `google-notificaciones-${identificador}`],
    )) as Array<{ id: string }>;
    const [empresa] = (await dataSource.query(
      `INSERT INTO empresas (
        rut, razon_social, nombre_fantasia, region_principal, comuna
      ) VALUES ($1, $2, 'Empresa de prueba', 'Metropolitana', 'Santiago')
      RETURNING id`,
      [`99${Date.now().toString().slice(-7)}-9`, razonSocial],
    )) as Array<{ id: string }>;
    empresaId = empresa.id;

    await dataSource.query(
      `INSERT INTO membresias_empresa (empresa_id, usuario_id, rol, activa)
       VALUES ($1, $2, 'administrador', true)`,
      [empresaId, usuario.id],
    );
    token = await jwtService.signAsync({
      sub: usuario.id,
      email,
      esSuperadministrador: false,
    });
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM empresas WHERE id = $1', [empresaId]);
      await dataSource.query('DELETE FROM usuarios WHERE email = $1', [email]);
      if (codigoFantasma) {
        await dataSource.query(
          'DELETE FROM licitaciones WHERE codigo_externo = $1',
          [codigoFantasma],
        );
      }
    }
    await app?.close();
  });

  it('exige autenticación', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaId}/notificaciones`)
      .expect(401);
  });

  it('crea una prueba, protege el detalle gratuito y permite marcarla leída', async () => {
    const prueba = await notificacionesService.crearPrueba(email, 91);
    codigoFantasma = prueba.codigoExterno;

    const listado = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaId}/notificaciones`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(listado.body.resumen.noLeidas).toBe(1);
    expect(listado.body.datos[0]).toMatchObject({
      esPrueba: true,
      leida: false,
      accesoCompleto: false,
      licitacion: null,
      porcentajeCompatibilidad: 91,
    });
    expect(listado.body.datos[0].mensaje).toContain('PRUEBA');

    await request(app.getHttpServer())
      .patch(
        `/api/v1/empresas/${empresaId}/notificaciones/${listado.body.datos[0].id}/leida`,
      )
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect((respuesta) => {
        expect(respuesta.body.leida).toBe(true);
      });

    const actualizado = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaId}/notificaciones`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(actualizado.body.resumen.noLeidas).toBe(0);
  });
});
