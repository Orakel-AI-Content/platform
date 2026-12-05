// Arquivo enviado como anexo da pauta (workspace#169, R2): só `.txt` e `.md`, lidos como texto
// no navegador e gravados como texto de referência com o nome do arquivo; o arquivo não é
// guardado. Módulo sem banco, para a tela conferir antes do envio o mesmo que o domínio confere.

/** Extensões aceitas, em minúsculas. */
export const ATTACHMENT_FILE_EXTENSIONS = ['.txt', '.md'] as const;

/** Teto do nome do arquivo guardado com o texto. */
export const ATTACHMENT_FILE_NAME_MAX_LENGTH = 255;

/** O nome termina numa extensão aceita (sem diferenciar maiúsculas) e tem algo antes dela. */
export function hasAttachmentFileExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return ATTACHMENT_FILE_EXTENSIONS.some(
    (extension) => lower.endsWith(extension) && lower.length > extension.length,
  );
}
