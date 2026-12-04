import { z } from 'zod';

function quitarDuplicados(valores: string[]): string[] {
  const encontrados = new Set<string>();

  return valores.filter((valor) => {
    const normalizado = valor.toLocaleLowerCase('es-CL');

    if (encontrados.has(normalizado)) {
      return false;
    }

    encontrados.add(normalizado);
    return true;
  });
}

export const guardarEtiquetasCapacidadesSchema = z
  .object({
    etiquetasCapacidades: z
      .array(
        z
          .string()
          .trim()
          .min(2, 'Cada etiqueta debe tener al menos 2 caracteres')
          .max(100, 'Cada etiqueta puede tener hasta 100 caracteres'),
      )
      .min(1, 'Selecciona al menos una etiqueta o capacidad')
      .max(50, 'Se permiten hasta 50 etiquetas y capacidades')
      .transform(quitarDuplicados),
  })
  .strict();

export type GuardarEtiquetasCapacidadesDto = z.infer<
  typeof guardarEtiquetasCapacidadesSchema
>;
