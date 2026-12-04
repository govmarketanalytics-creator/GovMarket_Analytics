import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import * as argon2 from "argon2";
import request from "supertest";
import { QueryFailedError } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { configureApp } from "../app.setup";
import { Usuario } from "../usuarios/entities/usuario.entity";
import { UsuariosService } from "../usuarios/usuarios.service";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";

// Prueba HTTP aislada: repositorio en memoria, sin usar la BD local ni Azure.
// La prueba registro-manual.e2e-spec.ts comprueba la persistencia PostgreSQL real.
describe("Registro manual HTTP (repositorio aislado)", () => {
  let app: INestApplication;
  const filas: Usuario[] = [];
  const datos = {
    nombres: "Usuario",
    apellidoPaterno: "Manual",
    email: "prueba-manual@example.com",
    password: "Una frase segura de prueba GMA",
    confirmarPassword: "Una frase segura de prueba GMA",
  };

  beforeAll(async () => {
    const repositorio = {
      create: (valores: Partial<Usuario>) => ({ ...valores, id: randomUUID() }),
      save: async (usuario: Usuario) => {
        if (filas.some((fila) => fila.email === usuario.email)) {
          throw new QueryFailedError(
            "",
            [],
            Object.assign(new Error("duplicado"), { code: "23505" }),
          );
        }
        filas.push(usuario);
        return usuario;
      },
      findOne: async ({ where }: { where: { id: string } }) =>
        filas.find((fila) => fila.id === where.id) || null,
      createQueryBuilder: () => {
        let parametros: Record<string, string> = {};
        const consulta = {
          addSelect: () => consulta,
          where: (_sql: string, valores: Record<string, string>) => {
            parametros = valores;
            return consulta;
          },
          getOne: async () =>
            filas.find((fila) =>
              parametros.email
                ? fila.email === parametros.email
                : fila.id === parametros.id,
            ) || null,
        };
        return consulta;
      },
    };
    const modulo = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: "s".repeat(64),
          signOptions: { expiresIn: 900 },
        }),
      ],
      controllers: [AuthController],
      providers: [
        AuthService,
        UsuariosService,
        JwtAuthGuard,
        { provide: getRepositoryToken(Usuario), useValue: repositorio },
        { provide: ConfigService, useValue: { getOrThrow: () => 900 } },
      ],
    }).compile();
    app = modulo.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => app?.close());

  it("valida datos y campos extra antes de guardar", async () => {
    await request(app.getHttpServer())
      .post("/api/v1/auth/registro")
      .send({ ...datos, esSuperadministrador: true })
      .expect(400);
    await request(app.getHttpServer())
      .post("/api/v1/auth/registro")
      .send({ ...datos, confirmarPassword: "otra contraseña que no coincide" })
      .expect(400);
    expect(filas).toHaveLength(0);
  });

  it("crea, normaliza, inicia sesión y no expone secretos en /me", async () => {
    const registro = await request(app.getHttpServer())
      .post("/api/v1/auth/registro")
      .send({ ...datos, email: " Prueba-Manual@Example.COM " })
      .expect(201);
    expect(Object.keys(registro.body).sort()).toEqual([
      "accessToken",
      "expiresIn",
      "tokenType",
    ]);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({
      email: datos.email,
      googleSub: null,
      correoVerificado: false,
      esSuperadministrador: false,
      estado: "activo",
    });
    expect(await argon2.verify(filas[0].passwordHash!, datos.password)).toBe(
      true,
    );
    const perfil = await request(app.getHttpServer())
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${registro.body.accessToken as string}`)
      .expect(200);
    expect(perfil.body).toMatchObject({
      email: datos.email,
      esSuperadministrador: false,
      correoVerificado: false,
    });
    expect(perfil.body).not.toHaveProperty("passwordHash");
    expect(perfil.body).not.toHaveProperty("googleSub");
    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: datos.email, password: datos.password })
      .expect(200);
    await request(app.getHttpServer())
      .post("/api/v1/auth/login")
      .send({ email: datos.email, password: "Clave equivocada de prueba" })
      .expect(401);
  });

  it("rechaza duplicados normalizados sin cambiar el hash", async () => {
    const hashOriginal = filas[0].passwordHash;
    await request(app.getHttpServer())
      .post("/api/v1/auth/registro")
      .send({ ...datos, email: datos.email.toUpperCase() })
      .expect(409);
    expect(filas).toHaveLength(1);
    expect(filas[0].passwordHash).toBe(hashOriginal);
  });
});
