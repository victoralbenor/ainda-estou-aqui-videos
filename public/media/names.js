export const cleanName = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 24) || 'convidado';
