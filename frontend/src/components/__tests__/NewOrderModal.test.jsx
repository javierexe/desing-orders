import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, test, expect, beforeEach, vi } from 'vitest';
import NewOrderModal from '../NewOrderModal';
import { api } from '../../lib/api';

beforeEach(() => {
  // Reset mocks before each test
  vi.clearAllMocks();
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

test('locks uniform lines while allowing a payment to be saved without a delivery date', async () => {
  const order = {
    code: 'OT-PILOT', client_name: 'Cliente', title: 'Uniformes',
    delivery_method: 'retiro', status: 'pre-pedido',
    items: [{ id: 1, description: 'Polerón · Talla M', quantity: 2, price: 20000,
      paid_amount: 0, due_date: null, uniform_variant: { sku: 'M', garment: 'Polerón', size: 'M' } }],
  };
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue({ ...order, status: 'recibido' });
  const onUpdated = vi.fn();
  render(<NewOrderModal open onClose={() => {}} onUpdated={onUpdated} editMode order={order} />);

  expect(screen.getByLabelText('Producto')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Cantidad')).toHaveAttribute('readonly');
  expect(screen.getByLabelText(/Precio total/)).toHaveAttribute('readonly');
  expect(screen.queryByRole('button', { name: /agregar ítem/i })).not.toBeInTheDocument();
  expect(screen.queryByTitle('Clonar ítem')).not.toBeInTheDocument();
  expect(screen.queryByTitle('Eliminar ítem')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Abono/), { target: { value: '2000' } });
  await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  expect(update).toHaveBeenCalledWith('OT-PILOT', expect.objectContaining({
    items: [expect.objectContaining({ id: 1, quantity: 2, price: 20000, paid_amount: 2000 })],
  }));
  update.mockRestore();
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
