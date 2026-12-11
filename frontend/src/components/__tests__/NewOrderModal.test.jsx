import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { test, expect, beforeEach, afterEach, vi } from 'vitest';
import NewOrderModal from '../NewOrderModal';
import { ConfirmDialogProvider } from '../ConfirmDialog';
import { api, authenticatedFetch } from '../../lib/api';
import { extractTextFromImage } from '../../utils/ocrServiceFrontend';
import PreviewModal from '../PreviewModal';

vi.mock('../../lib/api', async importOriginal => ({
  ...await importOriginal(),
  authenticatedFetch: vi.fn(),
}));
vi.mock('../../utils/ocrServiceFrontend', () => ({ extractTextFromImage: vi.fn() }));

beforeEach(() => {
  // Reset mocks before each test
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const catalog = [
  { sku: 'M', garment: 'Polerón', size: 'M', unit_price: 13000 },
  { sku: '8', garment: 'Polerón', size: '8', unit_price: 11000 },
  { sku: 'XL2', garment: 'Polerón', size: 'XL', unit_price: 14000 },
  { sku: '10', garment: 'Polerón', size: '10', unit_price: 12000 },
  { sku: 'S', garment: 'Polera', size: 'S', unit_price: 5000 },
  { sku: 'XL', garment: 'Polerón con Cierre Largo', size: 'XXXL', unit_price: 15000 },
];

function selectGarmentAndSize(index, garment, sku) {
  fireEvent.change(screen.getByLabelText(`Prenda ${index}`), { target: { value: garment } });
  fireEvent.change(screen.getByLabelText(`Talla ${index}`), { target: { value: sku } });
}

function uniformOrder(status = 'pre-pedido') {
  return {
    code: 'OT-PILOT', client_name: 'Cliente', title: 'Uniformes',
    delivery_method: 'retiro', status, uniform_revision: 'revision',
    items: [
      { id: 1, description: 'Polerón · Talla M', quantity: 2, price: 20000,
        paid_amount: 0, due_date: null, uniform_variant: { sku: 'M', garment: 'Polerón', size: 'M' } },
      { id: 2, description: 'Polera · Talla S', quantity: 1, price: 5000,
        paid_amount: 0, due_date: null, uniform_variant: { sku: 'S', garment: 'Polera', size: 'S' } },
    ],
  };
}

function mockCatalog() {
  vi.spyOn(api, 'get').mockImplementation(async path => path === '/uniform-catalog' ? catalog : []);
}

function pickReceipts(...names) {
  const files = names.map(name => new File(["synthetic"], name, { type: "image/png" }));
  fireEvent.change(document.querySelector('input[type="file"]'), { target: { files } });
}

function uploadedReceipt(name) {
  return { url: `https://storage.example.test/public/${name}`, storage_key: `comprobantes/${name}` };
}

const response = body => ({ ok: true, json: async () => body });

test('retrying a receipt link does not create another order or upload again', async () => {
  vi.spyOn(api, "get").mockImplementation(async path =>
    path === "/clientes?activo=true" ? [{ id: 1, nombre: "Cliente de prueba" }] : []);
  extractTextFromImage.mockResolvedValueOnce({ success: true, text: "" });
  const receipt = { ...uploadedReceipt("new.png"), filename: "new.png", id: 1 };
  const create = vi.spyOn(api, "createOrder").mockResolvedValue({ code: "OT-NEW" });
  authenticatedFetch.mockResolvedValueOnce(response(receipt))
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce(response(receipt));
  const onCreated = vi.fn();
  render(<NewOrderModal open onCreated={onCreated} />);

  fireEvent.change(screen.getByPlaceholderText("Buscar o crear cliente..."), { target: { value: "Cliente" } });
  await userEvent.click(await screen.findByRole("button", { name: "Cliente de prueba" }));
  fireEvent.change(screen.getByPlaceholderText("Nombre del proyecto"), { target: { value: "Pedido de prueba" } });
  fireEvent.change(screen.getByLabelText("Fecha entrega"), { target: { value: "2099-12-20" } });
  pickReceipts("new.png");
  await userEvent.click(screen.getByRole("button", { name: "Adjuntar sin aplicar monto" }));
  await screen.findByText("new.png");
  await userEvent.click(screen.getByRole("button", { name: "Crear pedido" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("El pedido OT-NEW se guardó");
  await userEvent.click(screen.getByRole("button", { name: "Reintentar vinculación" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ code: "OT-NEW", receipts: [receipt] }));
  expect(create).toHaveBeenCalledTimes(1);
  expect(authenticatedFetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/upload-abono-image", "/api/orders/OT-NEW/receipts", "/api/orders/OT-NEW/receipts",
  ]);
});

test('attaches after OCR fails without requiring an item or changing the payment', async () => {
  mockCatalog();
  extractTextFromImage.mockRejectedValueOnce(new Error('OCR no disponible'));
  authenticatedFetch.mockResolvedValueOnce(response(uploadedReceipt("manual.png")));
  render(<NewOrderModal open editMode order={uniformOrder()} />);

  pickReceipts("manual.png");
  expect(await screen.findByText("OCR no disponible")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Adjuntar sin aplicar monto" }));

  expect(await screen.findByTitle("Ver comprobante")).toBeInTheDocument();
  expect(authenticatedFetch.mock.calls[0][1].body.get("file").name).toBe("manual.png");
  expect(screen.getByLabelText("Abono 1").value).not.toMatch(/[1-9]/);
});

test('reports a missing OCR amount and still allows attaching without a payment', async () => {
  mockCatalog();
  extractTextFromImage.mockResolvedValueOnce({ success: true, text: "Transferencia exitosa" });
  authenticatedFetch.mockResolvedValueOnce(response(uploadedReceipt("sin-monto.png")));
  render(<NewOrderModal open editMode order={uniformOrder()} />);

  pickReceipts("sin-monto.png");
  expect(await screen.findByText("No se detectó un monto")).toBeInTheDocument();
  expect(screen.queryByText("Monto detectado")).not.toBeInTheDocument();
  expect(screen.queryByText(/Confianza/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Usar este monto" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Adjuntar sin aplicar monto" }));

  expect(await screen.findByTitle("Ver comprobante")).toBeInTheDocument();
  expect(screen.getByLabelText("Abono 1").value).not.toMatch(/[1-9]/);
});

test('locks the form during an upload without making the fieldset the scroll container', async () => {
  mockCatalog();
  extractTextFromImage.mockRejectedValueOnce(new Error('OCR no disponible'));
  let finishUpload;
  authenticatedFetch.mockReturnValueOnce(new Promise(resolve => { finishUpload = resolve; }));
  render(<NewOrderModal open editMode order={uniformOrder()} />);

  const scroller = document.querySelector('form .overflow-y-auto');
  expect(scroller.tagName).toBe("DIV");
  expect(scroller.closest("fieldset")).not.toBeNull();
  pickReceipts("lento.png");
  await userEvent.click(await screen.findByRole("button", { name: "Adjuntar sin aplicar monto" }));
  await waitFor(() => expect(screen.getByLabelText("Abono 1")).toBeDisabled());

  finishUpload(response(uploadedReceipt("lento.png")));
  expect(await screen.findByTitle("Ver comprobante")).toBeInTheDocument();
  expect(screen.getByLabelText("Abono 1")).toBeEnabled();
});

test('retains the failed image and applies its payment once; the next image gets fresh OCR', async () => {
  mockCatalog();
  extractTextFromImage.mockResolvedValueOnce({ success: true, text: "Monto transferido $10.000" })
    .mockResolvedValueOnce({ success: true, text: "Monto transferido $2.000" });
  authenticatedFetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ detail: "Storage no disponible" }) })
    .mockResolvedValueOnce(response(uploadedReceipt("first.png")))
    .mockResolvedValueOnce(response({ ...uploadedReceipt("first.png"), id: 8 }));
  const order = uniformOrder();
  const update = vi.spyOn(api, "updateOrder").mockResolvedValue(order);
  render(<NewOrderModal open editMode order={order} />);

  pickReceipts("first.png", "second.png");
  const confirm = await screen.findByRole("button", { name: "Usar este monto" });
  fireEvent.change(screen.getByRole("option", { name: "Selecciona un item..." }).parentElement, { target: { value: "1" } });
  await userEvent.click(confirm);
  expect(await screen.findByRole("alert")).toHaveTextContent("Storage no disponible");
  expect(screen.getByLabelText("Abono 1").value).not.toMatch(/[1-9]/);
  expect(screen.getByRole("button", { name: "Guardar cambios" })).toBeDisabled();
  expect(extractTextFromImage).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("button", { name: "Reintentar subida" }));
  await waitFor(() => expect(extractTextFromImage.mock.calls.map(([file]) => file.name))
    .toEqual(["first.png", "second.png"]));
  expect(authenticatedFetch.mock.calls.slice(0, 2).map(([, request]) => request.body.get("file").name))
    .toEqual(["first.png", "first.png"]);
  expect(screen.getByRole("option", { name: "Selecciona un item..." }).parentElement.value).toBe("");
  await userEvent.click(screen.getByRole("button", { name: "Omitir archivo" }));
  await userEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
  await waitFor(() => expect(update).toHaveBeenCalledWith(order.code, expect.objectContaining({
    status: "recibido", items: [expect.objectContaining({ paid_amount: 10000 }), expect.anything()],
  })));
});

test('retries only failed receipt links and previews a persisted receipt on reopen', async () => {
  mockCatalog();
  extractTextFromImage.mockImplementation(async () => ({ success: true, text: "" }));
  const order = uniformOrder();
  const first = { ...uploadedReceipt("first.png"), filename: "first.png", id: 11 };
  const second = { ...uploadedReceipt("second.png"), filename: "second.png", id: 12 };
  const signedUrl = "https://storage.example.test/sign/second.png?token=synthetic";
  authenticatedFetch.mockResolvedValueOnce(response(first))
    .mockResolvedValueOnce(response(second))
    .mockResolvedValueOnce(response(first))
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce(response(second))
    .mockResolvedValueOnce(response({ url: signedUrl }));
  const update = vi.spyOn(api, "updateOrder").mockResolvedValue(order);
  const onUpdated = vi.fn();
  const { rerender } = render(<><NewOrderModal open editMode order={order} onUpdated={onUpdated} /><PreviewModal /></>);

  pickReceipts("first.png", "second.png");
  await userEvent.click(screen.getByRole("button", { name: "Adjuntar sin aplicar monto" }));
  await screen.findByText("first.png");
  await userEvent.click(screen.getByRole("button", { name: "Adjuntar sin aplicar monto" }));
  await screen.findByText("second.png");
  await userEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("no se pudieron vincular");
  expect(onUpdated).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Reintentar vinculación" }));
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ receipts: [first, second] })));
  expect(update).toHaveBeenCalledTimes(1);
  expect(authenticatedFetch.mock.calls.slice(2).map(([, request]) => JSON.parse(request.body).storage_key))
    .toEqual([first.storage_key, second.storage_key, second.storage_key]);

  rerender(<><NewOrderModal open={false} /><PreviewModal /></>);
  rerender(<><NewOrderModal open editMode order={{ ...order, receipts: [first, second] }} /><PreviewModal /></>);
  await userEvent.click(screen.getAllByTitle("Ver comprobante")[1]);
  await waitFor(() => expect(document.querySelector('img[alt="Comprobante de abono"]')).toHaveAttribute("src", signedUrl));
  fireEvent.load(document.querySelector('img[alt="Comprobante de abono"]'));
  expect(screen.getByRole("img", { name: "Comprobante de abono" })).toHaveAttribute("src", signedUrl);
  expect(authenticatedFetch.mock.lastCall[0]).toBe("/api/receipt-image?storage_key=comprobantes%2Fsecond.png");
});

test('preview retry requests a fresh signed URL after failures and expiry', async () => {
  const signed = n => `https://storage.example.test/sign/r.png?token=synthetic-${n}`;
  authenticatedFetch.mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce(response({ url: signed(1) }))
    .mockResolvedValueOnce(response({ url: signed(2) }));
  render(<PreviewModal />);
  window.dispatchEvent(new CustomEvent('open-comprobante-preview', {
    detail: { url: 'https://storage.example.test/public/r.png', storageKey: 'comprobantes/r.png' },
  }));
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo abrir');

  await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  const image = () => document.querySelector('img[alt="Comprobante de abono"]');
  await waitFor(() => expect(image()).toHaveAttribute('src', signed(1)));
  fireEvent.error(image());
  await userEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
  await waitFor(() => expect(image()).toHaveAttribute('src', signed(2)));
  expect(authenticatedFetch).toHaveBeenCalledTimes(3);
  expect(new Set(authenticatedFetch.mock.calls.map(([path]) => path)))
    .toEqual(new Set(['/api/receipt-image?storage_key=comprobantes%2Fr.png']));
});

test('shows eye icon and opens preview modal on click', async () => {
  const onClose = vi.fn();
  render(<NewOrderModal open={true} onClose={onClose} editMode={true} order={{ code: 'T1', abono_image_url: '/uploads/comprobantes/test.png' }} />);

  // Eye button should be present
  const eyeBtn = await screen.findByRole('button', { name: /ver comprobante/i });
  expect(eyeBtn).toBeInTheDocument();

  // Click it - dispatches custom event 'open-comprobante-preview'
  const eventSpy = vi.fn();
  window.addEventListener('open-comprobante-preview', eventSpy);
  
  await userEvent.click(eyeBtn);

  // Verify event was dispatched
  expect(eventSpy).toHaveBeenCalled();
  
  window.removeEventListener('open-comprobante-preview', eventSpy);
});

test('renders file input for comprobante upload', async () => {
  render(<NewOrderModal open={true} onClose={() => {}} editMode={false} />);

  // The input is a file input; query by type
  const fileInput = document.querySelector('input[type="file"]');
  expect(fileInput).toBeInTheDocument();
});

test('allows payment-only editing for a completed uniform order', async () => {
  mockCatalog();
  const order = uniformOrder('listo');
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue({ ...order, status: 'recibido' });
  const onUpdated = vi.fn();
  render(<NewOrderModal open onClose={() => {}} onUpdated={onUpdated} editMode order={order} />);

  expect(screen.getByLabelText('Cantidad 1')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Fecha entrega 1')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Precio total 1')).toHaveAttribute('readonly');
  expect(screen.getByRole('button', { name: /agregar prenda/i })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Abono 1'), { target: { value: '2000' } });
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    uniform_revision: 'revision',
    items: [expect.objectContaining({ id: 1, quantity: 2, price: 20000, paid_amount: 2000 }), expect.anything()],
  }));
});

test('edits catalog variants with historical and current prices', async () => {
  mockCatalog();
  const order = uniformOrder();
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue(order);
  const onClose = vi.fn();
  render(<NewOrderModal open onClose={onClose} editMode order={order} />);
  await screen.findAllByRole('option', { name: 'Polerón con Cierre Largo' });
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  expect(screen.getByLabelText('Precio total 1')).toHaveValue('$30.000');
  await userEvent.click(screen.getByRole('button', { name: 'Quitar prenda 2' }));
  selectGarmentAndSize(1, 'Polera', 'S');
  expect(screen.getByLabelText('Precio total 1')).toHaveValue('$15.000');
  await userEvent.click(screen.getByRole('button', { name: /agregar prenda/i }));
  expect(screen.getByLabelText('Prenda 2')).toHaveValue('');
  expect(screen.getByLabelText('Talla 2')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Prenda 2'), { target: { value: 'Polerón con Cierre Largo' } });
  expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Talla 2'), { target: { value: 'XL' } });
  expect(screen.getByLabelText('Precio total 2')).toHaveValue('$15.000');
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    uniform_revision: 'revision',
    items: [
      expect.objectContaining({ id: 1, quantity: 3, price: 15000, uniform_variant: { sku: 'S', garment: 'Polera', size: 'S' } }),
      expect.objectContaining({ quantity: 1, price: 15000, uniform_variant: { sku: 'XL', garment: 'Polerón con Cierre Largo', size: 'XXXL' } }),
    ],
  })));
  expect(onClose).toHaveBeenCalled();
});

test('distinguishes sleeve and color options and filters other schools', async () => {
  const shirt = { sku: 'SHIRT-ML-M', school: 'san-francisco', garment: 'Polera Deportiva',
    sleeve: 'larga', color: '', size: 'M', unit_price: 18900 };
  vi.spyOn(api, 'get').mockResolvedValue([
    ...catalog, shirt, { ...shirt, sku: 'SHIRT-MC-M', sleeve: 'corta' },
    { ...shirt, sku: 'OTHER-M', school: 'otra', garment: 'Otra escuela' },
  ]);
  const order = uniformOrder();
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue(order);
  render(<NewOrderModal open onClose={() => {}} editMode order={order} />);
  await screen.findAllByRole('option', { name: 'Polera Deportiva' });
  expect(screen.queryByRole('option', { name: 'Otra escuela' })).not.toBeInTheDocument();
  selectGarmentAndSize(1, 'Polera Deportiva', 'SHIRT-ML-M');
  expect(screen.getByRole('option', { name: 'Manga corta · M' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Manga larga · M' })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Abono 1'), { target: { value: '2000' } });
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    items: [expect.objectContaining({ price: 37800, paid_amount: 2000,
      uniform_variant: expect.objectContaining({ school: 'san-francisco', sleeve: 'larga' }) }), expect.anything()],
  })));
});

test('sorts sizes naturally, changes size pricing, and blocks duplicate selections', async () => {
  const sizes = ['4', '6', '8', '10', '12', '14', '16', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
  vi.spyOn(api, 'get').mockImplementation(async path => path === '/uniform-catalog'
    ? [...sizes].reverse().map(size => ({ sku: size, garment: 'Polerón', size, unit_price: 11000 }))
      .concat(catalog.filter(item => item.garment !== 'Polerón')) : []);
  render(<NewOrderModal open onClose={() => {}} editMode order={uniformOrder()} />);
  await screen.findAllByRole('option', { name: 'Polerón con Cierre Largo' });
  expect(Array.from(screen.getByLabelText('Talla 1').options, option => option.textContent))
    .toEqual(['Selecciona', ...sizes]);
  fireEvent.change(screen.getByLabelText('Talla 1'), { target: { value: '8' } });
  expect(screen.getByLabelText('Precio total 1')).toHaveValue('$22.000');
  await userEvent.click(screen.getByRole('button', { name: /agregar prenda/i }));
  fireEvent.change(screen.getByLabelText('Prenda 3'), { target: { value: 'Polerón' } });
  expect(screen.getByLabelText('Talla 3').querySelector('option[value="8"]')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Talla 3'), { target: { value: '10' } });
  expect(screen.getByLabelText('Precio total 3')).toHaveValue('$11.000');
});

test('requires confirmation during production and preserves changes on conflict', async () => {
  mockCatalog();
  const update = vi.spyOn(api, 'updateOrder').mockRejectedValue(new Error('HTTP 409: El pedido cambió.'));
  render(<ConfirmDialogProvider><NewOrderModal open onClose={() => {}} editMode order={uniformOrder('producción')} /></ConfirmDialogProvider>);
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(update).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Confirmar cambios' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('El pedido cambió');
  expect(screen.getByLabelText('Cantidad 1')).toHaveValue(3);
  expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({ uniform_edit_confirmed: true }));
});

test('prevents removing a paid line or lowering its price below payment', () => {
  mockCatalog();
  const order = uniformOrder();
  order.items[0].paid_amount = 12000;
  render(<NewOrderModal open onClose={() => {}} editMode order={order} />);
  expect(screen.getByRole('button', { name: 'Quitar prenda 1' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '1' } });
  expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
});

test('refreshes changed catalog prices without discarding the edits', async () => {
  mockCatalog();
  const update = vi.spyOn(api, 'updateOrder')
    .mockRejectedValueOnce(new Error('HTTP 409: El precio cambió.'))
    .mockResolvedValueOnce(uniformOrder());
  render(<NewOrderModal open onClose={() => {}} editMode order={uniformOrder()} />);
  await screen.findAllByRole('option', { name: 'Polerón con Cierre Largo' });
  selectGarmentAndSize(1, 'Polerón con Cierre Largo', 'XL');
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('El precio cambió');
  api.get.mockImplementation(async path => path === '/uniform-catalog'
    ? catalog.map(item => item.sku === 'XL' ? { ...item, unit_price: 16000 } : item) : []);
  await userEvent.click(screen.getByRole('button', { name: /actualizar catálogo/i }));
  await waitFor(() => expect(screen.getByLabelText('Precio total 1')).toHaveValue('$32.000'));
  expect(screen.getByLabelText('Talla 1')).toHaveValue('XL');
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  expect(update).toHaveBeenLastCalledWith('OT-PILOT', expect.objectContaining({
    items: [expect.objectContaining({ price: 32000, quantity: 2 }), expect.anything()],
  }));
});

test('keeps the original revision when the parent refreshes an open order', async () => {
  mockCatalog();
  const order = uniformOrder();
  const update = vi.spyOn(api, 'updateOrder').mockRejectedValue(new Error('HTTP 409: El pedido cambió.'));
  const { rerender } = render(<NewOrderModal open onClose={() => {}} editMode order={order} />);
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  const refreshed = uniformOrder();
  refreshed.uniform_revision = 'new-revision';
  refreshed.items[0].paid_amount = 1000;
  rerender(<NewOrderModal open onClose={() => {}} editMode order={refreshed} />);
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    uniform_revision: 'revision',
    items: [expect.objectContaining({ quantity: 3, paid_amount: 0 }), expect.anything()],
  })));
});

test('standard order line controls remain editable', async () => {
  const order = {
    code: 'OT-STANDARD', client_name: 'Cliente', title: 'Estándar',
    delivery_method: 'retiro', status: 'recibido',
    items: [{ id: 2, description: 'Producto', quantity: 1, price: 1000, paid_amount: 0, due_date: '2026-12-10' }],
  };
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue(order);
  render(<NewOrderModal open onClose={() => {}} editMode order={order} />);
  expect(screen.getByLabelText('Cantidad')).not.toHaveAttribute('readonly');
  expect(screen.getByLabelText(/Precio total/)).not.toHaveAttribute('readonly');
  expect(screen.getByRole('button', { name: /agregar ítem/i })).toBeInTheDocument();
  expect(screen.getByTitle('Clonar ítem')).toBeInTheDocument();
  expect(screen.getByTitle('Eliminar ítem')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '3' } });
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-STANDARD', expect.objectContaining({
    items: [expect.objectContaining({ quantity: 3 })],
  })));
  update.mockRestore();
});

test('removing and re-adding a garment restores its identity and recorded price', async () => {
  mockCatalog();
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue(uniformOrder());
  const order = uniformOrder();
  order.items[1] = { ...order.items[1], quantity: 2, price: 8000, due_date: '2026-12-20' };
  render(<NewOrderModal open onClose={() => {}} editMode order={order} />);
  await screen.findAllByRole('option', { name: 'Polera' });
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByRole('button', { name: 'Quitar prenda 2' }));
  await userEvent.click(screen.getByRole('button', { name: /agregar prenda/i }));
  selectGarmentAndSize(2, 'Polera', 'S');
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    items: [expect.anything(), expect.objectContaining({ id: 2, quantity: 2, price: 8000, paid_amount: 0, due_date: '2026-12-20' })],
  })));
});

test('selecting a removed SKU on a new line restores its identity without randomUUID', async () => {
  vi.stubGlobal('crypto', {});
  vi.spyOn(api, 'get').mockResolvedValue([...catalog].reverse());
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue(uniformOrder());
  render(<NewOrderModal open onClose={() => {}} editMode order={uniformOrder()} />);
  await screen.findAllByRole('option', { name: 'Polerón con Cierre Largo' });
  await userEvent.click(screen.getByRole('button', { name: 'Quitar prenda 2' }));
  await userEvent.click(screen.getByRole('button', { name: /agregar prenda/i }));
  selectGarmentAndSize(2, 'Polera', 'S');
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    items: [expect.anything(), expect.objectContaining({ id: 2, price: 5000, paid_amount: 0 })],
  })));
});

test('receipt clearing advances only its own revision and preserves the draft', async () => {
  mockCatalog();
  authenticatedFetch.mockResolvedValue({ ok: true, json: async () => [] });
  const original = { ...uniformOrder(), abono_image_url: '/receipt.png' };
  const update = vi.spyOn(api, 'updateOrder')
    .mockResolvedValueOnce({ ...original, abono_image_url: null, uniform_revision: 'after-clear' })
    .mockResolvedValueOnce(original);
  render(<NewOrderModal open onClose={() => {}} editMode order={original} />);
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByTitle('Eliminar comprobante'));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-PILOT', {
    abono_image_url: '', uniform_revision: 'revision',
  }));
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenLastCalledWith('OT-PILOT', expect.objectContaining({
    uniform_revision: 'after-clear', items: [expect.objectContaining({ quantity: 3 }), expect.anything()],
  })));
});

test('receipt clearing does not hide a genuine concurrent edit', async () => {
  mockCatalog();
  authenticatedFetch.mockResolvedValue({ ok: true, json: async () => [] });
  const update = vi.spyOn(api, 'updateOrder').mockRejectedValue(new Error('HTTP 409: El pedido cambió.'));
  render(<NewOrderModal open onClose={() => {}} editMode order={{
    ...uniformOrder(), abono_image_url: '/receipt.png',
  }} />);
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByTitle('Eliminar comprobante'));
  expect(await screen.findByRole('alert')).toHaveTextContent('El pedido cambió');
  expect(screen.getByLabelText('Cantidad 1')).toHaveValue(3);
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenLastCalledWith('OT-PILOT', expect.objectContaining({
    uniform_revision: 'revision', items: [expect.objectContaining({ quantity: 3 }), expect.anything()],
  })));
});

test('deletes a stored receipt before clearing the legacy URL', async () => {
  mockCatalog();
  authenticatedFetch
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => [] });
  const original = {
    ...uniformOrder(), abono_image_url: '/receipt.png',
    receipts: [{ id: 8, url: '/receipt.png', filename: 'receipt.png' }],
  };
  const updated = { ...original, receipts: [], abono_image_url: null, uniform_revision: 'after-clear' };
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue(updated);
  const onUpdated = vi.fn();
  render(<NewOrderModal open onClose={() => {}} onUpdated={onUpdated} editMode order={original} />);
  await userEvent.click(screen.getByTitle('Eliminar comprobante'));
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updated));
  expect(authenticatedFetch).toHaveBeenNthCalledWith(1, '/api/orders/OT-PILOT/receipts/8', { method: 'DELETE' });
  expect(update).toHaveBeenCalledWith('OT-PILOT', { abono_image_url: '', uniform_revision: 'revision' });
});

test('does not remove a receipt locally when deletion fails', async () => {
  mockCatalog();
  authenticatedFetch.mockResolvedValue({ ok: false, status: 500 });
  render(<NewOrderModal open onClose={() => {}} editMode order={{
    ...uniformOrder(), receipts: [{ id: 8, url: '/receipt.png', filename: 'receipt.png' }],
  }} />);
  await userEvent.click(screen.getByTitle('Eliminar comprobante'));
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo eliminar');
  expect(screen.getByTitle('Eliminar comprobante')).toBeInTheDocument();
});

test('blocks a structural edit that reduces a mixed order payment', () => {
  mockCatalog();
  const order = uniformOrder();
  order.items.push({ id: 3, description: 'Otro producto', quantity: 1, price: 1000, paid_amount: 500 });
  render(<NewOrderModal open onClose={() => {}} editMode order={order} />);
  fireEvent.change(screen.getByLabelText('Abono 3'), { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText('Cantidad 1'), { target: { value: '3' } });
  expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
});
