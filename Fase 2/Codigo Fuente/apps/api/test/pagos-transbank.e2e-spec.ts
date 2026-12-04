import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { TransbankWebpayService } from '../src/pagos/transbank-webpay.service';

describe('Pagos de prueba con Transbank (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let tokenAdministrador: string;
  let tokenAnalista: string;
  let empresaId: string;
  let datosOrden:
    { buyOrder: string; sessionId: string; monto: number } | undefined;

  const identificador = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const emailAdministrador = `pago-admin-${identificador}@example.com`;
  const emailAnalista = `pago-analista-${identificador}@example.com`;
  const tokenWebpay = `token-prueba-${identificador}`;

  const transbankMock = {
    crear: vi.fn(async (buyOrder: string, sessionId: string, monto: number) => {
      datosOrden = { buyOrder, sessionId, monto };
      return {
        token: tokenWebpay,
        url: 'https://webpay3gint.transbank.cl/webpayserver/initTransaction',
      };
    }),
    confirmar: vi.fn(async () => ({
      amount: datosOrden?.monto,
      status: 'AUTHORIZED',
      buy_order: datosOrden?.buyOrder,
      session_id: datosOrden?.sessionId,
      card_detail: { card_number: '6623' },
      transaction_date: '2026-10-24T20:00:00.000Z',
      authorization_code: '1213',
      payment_type_code: 'VN',
      response_code: 0,
      installments_number: 0,
    })),
  };

  beforeAll(async () => {
    const modulo: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(TransbankWebpayService)
      .useValue(transbankMock)
      .compile();

    app = modulo.createNestApplication();
    configureApp(app);
    await app.init();

    dataSource = app.get(DataSource);
    const jwtService = app.get(JwtService);
    const [administrador] = (await dataSource.query(
      `INSERT INTO usuarios (
        email, google_sub, nombres, apellido_paterno, correo_verificado
      ) VALUES ($1, $2, 'Admin', 'Pagos', true) RETURNING id`,
      [emailAdministrador, `google-pago-admin-${identificador}`],
    )) as Array<{ id: string }>;
    const [analista] = (await dataSource.query(
      `INSERT INTO usuarios (
        email, google_sub, nombres, apellido_paterno, correo_verificado
      ) VALUES ($1, $2, 'Analista', 'Pagos', true) RETURNING id`,
      [emailAnalista, `google-pago-analista-${identificador}`],
    )) as Array<{ id: string }>;
    const [empresa] = (await dataSource.query(
      `INSERT INTO empresas (
        rut, razon_social, nombre_fantasia, region_principal, comuna
      ) VALUES ($1, $2, 'Empresa Pago Prueba', 'Metropolitana', 'Santiago')
      RETURNING id`,
      [
        `98${Date.now().toString().slice(-7)}-7`,
        `Empresa Pago ${identificador}`,
      ],
    )) as Array<{ id: string }>;
    empresaId = empresa.id;

    await dataSource.query(
      `INSERT INTO membresias_empresa (empresa_id, usuario_id, rol, activa)
       VALUES ($1, $2, 'administrador', true),
              ($1, $3, 'analista_comercial', true)`,
      [empresaId, administrador.id, analista.id],
    );

    tokenAdministrador = await jwtService.signAsync({
      sub: administrador.id,
      email: emailAdministrador,
      esSuperadministrador: false,
    });
    tokenAnalista = await jwtService.signAsync({
      sub: analista.id,
      email: emailAnalista,
      esSuperadministrador: false,
    });
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM empresas WHERE id = $1', [empresaId]);
      await dataSource.query('DELETE FROM usuarios WHERE email IN ($1, $2)', [
        emailAdministrador,
        emailAnalista,
      ]);
    }
    await app?.close();
  });

  it('impide que un usuario sin rol administrador inicie un pago', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaId}/pagos/webpay-plus/iniciar`)
      .set('Authorization', `Bearer ${tokenAnalista}`)
      .send({ plan: 'individual' })
      .expect(403);
  });

  it('activa Premium al autorizar el pago y evita extenderlo dos veces', async () => {
    const inicio = await request(app.getHttpServer())
      .post(`/api/v1/empresas/${empresaId}/pagos/webpay-plus/iniciar`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .send({ plan: 'individual' })
      .expect(200);

    expect(inicio.body).toMatchObject({
      ambiente: 'integracion',
      pagoReal: false,
      plan: { id: 'individual', monto: 9990, mesesVigencia: 1 },
      formulario: { metodo: 'POST', tokenWs: tokenWebpay },
    });
    expect(transbankMock.crear).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      9990,
      expect.stringContaining('/api/v1/pagos/transbank/webpay-plus/retorno'),
    );

    await request(app.getHttpServer())
      .post('/api/v1/pagos/transbank/webpay-plus/retorno')
      .type('form')
      .send({ token_ws: tokenWebpay })
      .expect(303);

    const resultado = await request(app.getHttpServer())
      .get(`/api/v1/empresas/${empresaId}/pagos/${inicio.body.pagoId}`)
      .set('Authorization', `Bearer ${tokenAdministrador}`)
      .expect(200);

    expect(resultado.body).toMatchObject({
      estado: 'autorizada',
      pagoReal: false,
      suscripcionActivada: true,
      monto: 9990,
      ultimosCuatroTarjeta: '6623',
      suscripcion: {
        plan: 'individual',
        estado: 'activa',
      },
    });
    const [suscripcionInicial] = (await dataSource.query(
      `SELECT plan, estado, vigente_desde AS "vigenteDesde",
              vigente_hasta AS "vigenteHasta"
       FROM suscripciones_empresa WHERE empresa_id = $1`,
      [empresaId],
    )) as Array<{
      plan: string;
      estado: string;
      vigenteDesde: Date;
      vigenteHasta: Date;
    }>;
    expect(suscripcionInicial).toMatchObject({
      plan: 'individual',
      estado: 'activa',
    });
    expect(suscripcionInicial.vigenteHasta.getTime()).toBeGreaterThan(
      suscripcionInicial.vigenteDesde.getTime(),
    );

    await request(app.getHttpServer())
      .post('/api/v1/pagos/transbank/webpay-plus/retorno')
      .type('form')
      .send({ token_ws: tokenWebpay })
      .expect(303);
    expect(transbankMock.confirmar).toHaveBeenCalledTimes(1);

    const [suscripcionDespuesDelReintento] = (await dataSource.query(
      `SELECT vigente_hasta AS "vigenteHasta"
       FROM suscripciones_empresa WHERE empresa_id = $1`,
      [empresaId],
    )) as Array<{ vigenteHasta: Date }>;
    expect(suscripcionDespuesDelReintento.vigenteHasta.toISOString()).toBe(
      suscripcionInicial.vigenteHasta.toISOString(),
    );
  });
});
