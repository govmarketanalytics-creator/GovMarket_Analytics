import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import * as argon2 from "argon2";
import request from "supertest";
import { DataSource } from "typeorm";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";

describe("Registro manual con persistencia PostgreSQL (e2e)", () => {
  let app: INestApplication;
  let dataSource: DataSource;
  const email = `registro-manual-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const datos = {
    nombres: "Prueba",
    apellidoPaterno: "Registro",
    apellidoMaterno: "Manual",
    email,
    password: "Una frase segura de prueba GMA",
    confirmarPassword: "Una frase segura de prueba GMA",
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = modulo.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized)
      await dataSource.query("DELETE FROM usuarios WHERE email = $1", [email]);
    await app?.close();
  });

  it("valida datos y no acepta privilegios desde el formulario", async () => {
    for (const cambio of [
      { confirmarPassword: "Una frase distinta a la clave" },
      { password: "corta", confirmarPassword: "corta" },
      { esSuperadministrador: true },
      { correoVerificado: true },
      { empresaId: "otra-empresa" },
      { plan: "premium" },
    ]) {
      await request(app.getHttpServer())
        .post("/api/v1/auth/registro")
        .send({ ...datos, ...cambio })
        .expect(400);
    }
    const [{ total }] = await dataSource.query(
      "SELECT COUNT(*)::int AS total FROM usuarios WHERE email = $1",
      [email],
    );
    expect(total).toBe(0);
  });

  it("persiste el usuario con hash y lo dirige al onboarding sin empresa ni Premium", async () => {
    const registro = await request(app.getHttpServer())
      .post("/api/v1/auth/registro")
      .send({ ...datos, email: ` ${email.toUpperCase()} ` })
      .expect(201);
    const token = registro.body.accessToken as string;
    const perfil = await request(app.getHttpServer())
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(perfil.body).toMatchObject({
      email,
      nombres: datos.nombres,
      apellidoPaterno: datos.apellidoPaterno,
      apellidoMaterno: datos.apellidoMaterno,
      correoVerificado: false,
      esSuperadministrador: false,
      estado: "activo",
    });
    expect(perfil.body).not.toHaveProperty("passwordHash");
    expect(perfil.body).not.toHaveProperty("googleSub");
    const [fila] = await dataSource.query(
      "SELECT password_hash, google_sub FROM usuarios WHERE email = $1",
      [email],
    );
    expect(fila.google_sub).toBeNull();
    expect(fila.password_hash).toMatch(/^\$argon2id\$/);
    expect(await argon2.verify(fila.password_hash, datos.password)).toBe(true);
    const [{ membresias }] = await dataSource.query(
      "SELECT COUNT(*)::int AS membresias FROM membresias_empresa WHERE usuario_id = $1",
      [perfil.body.id],
    );
    expect(membresias).toBe(0);
    const onboarding = await request(app.getHttpServer())
      .get("/api/v1/onboarding/estado")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(onboarding.body.empresa).toBeNull();
    expect(onboarding.body.pasoSiguiente).toBe("empresa");
    await request(app.getHttpServer())
      .get("/api/v1/empresas")
      .set("Authorization", `Bearer ${token}`)
      .expect(403);
  });

  it("permite ingresar después con contraseña y rechaza duplicados sin reemplazarla", async () => {
    await request(app.getHttpServer())
      .post("/api/v1/auth/registro")
      .send(datos)
      .expect(409);
    const [{ total }] = await dataSource.query(
      "SELECT COUNT(*)::int AS total FROM usuarios WHERE email = $1",
      [email],
    );
    expect(total).toBe(1);
    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email, password: datos.password })
      .expect(200);
    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email, password: "Una clave equivocada de prueba" })
      .expect(401);
  });
});
