import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import NewOrderModal from '../NewOrderModal';
import { api } from '../../lib/api';

afterEach(() => vi.restoreAllMocks());

test('manual orders find and save uniform sizes while remaining editable', async () => {
  const products = [
    { id: 1, nombre: 'Polerón con Cierre', precio_base: 36900, especificaciones: { uniform_pilot_size: 'M' } },
    { id: 2, nombre: 'Polerón con Cierre', precio_base: 36900, especificaciones: { uniform_pilot_size: 'XXXL' } },
    { id: 3, nombre: 'Producto estándar', descripcion: 'Descripción única', precio_base: 5000, especificaciones: null },
  ];
  vi.spyOn(api, 'get').mockImplementation(async (path) =>
    path === '/productos' ? products : [{ id: 1, nombre: 'Cliente de prueba' }]
  );
  const create = vi.spyOn(api, 'createOrder').mockImplementation(async (payload) => ({
    ...payload, code: 'OT-TEST',
  }));
  const update = vi.spyOn(api, 'updateOrder').mockResolvedValue({ code: 'OT-TEST' });
  const user = userEvent.setup();
  const { rerender } = render(<NewOrderModal open onClose={() => {}} />);

  await user.type(screen.getByLabelText('Proyecto'), 'Uniformes');
  await user.type(screen.getByPlaceholderText('Buscar o crear cliente...'), 'Cliente');
  await user.click(await screen.findByRole('button', { name: /Cliente de prueba/i }));

  const product = screen.getByLabelText('Producto');
  await user.type(product, 'Descripción única');
  await user.click(await screen.findByRole('button', { name: /Producto estándar/i }));
  expect(product).toHaveValue('Producto estándar');
  expect(screen.getByLabelText(/Precio total/)).toHaveValue('5.000');

  await user.clear(product);
  await user.type(product, 'XXXL');
  const variant = await screen.findByRole('button', { name: /Polerón con Cierre · Talla XXXL/i });
  expect(screen.queryByRole('button', { name: /Polerón con Cierre · Talla M/i })).not.toBeInTheDocument();
  await user.click(variant);
  expect(product).toHaveValue('Polerón con Cierre · Talla XXXL');
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '2' } });
  expect(screen.getByLabelText(/Precio total/)).toHaveValue('73.800');
  fireEvent.change(screen.getByLabelText('Fecha entrega'), { target: { value: '2099-12-10' } });
  await user.click(screen.getByRole('button', { name: 'Crear pedido' }));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  const payload = create.mock.calls[0][0];
  expect(payload.items).toEqual([expect.objectContaining({
    description: 'Polerón con Cierre · Talla XXXL', quantity: 2, price: 73800,
  })]);

  rerender(<NewOrderModal open onClose={() => {}} editMode order={{ ...payload, code: 'OT-TEST' }} />);
  expect(screen.getByLabelText('Producto')).not.toHaveAttribute('readonly');
  expect(screen.getByLabelText('Cantidad')).not.toHaveAttribute('readonly');
  expect(screen.getByLabelText(/Precio total/)).not.toHaveAttribute('readonly');
  fireEvent.change(screen.getByLabelText(/Precio total/), { target: { value: '70000' } });
  await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('OT-TEST', expect.objectContaining({
    items: [expect.objectContaining({ description: 'Polerón con Cierre · Talla XXXL', quantity: 2, price: 70000 })],
  })));
});
