import React, { useState, useEffect } from 'react';
import { Search, CheckCircle, XCircle, Loader2, Eye, EyeOff } from 'lucide-react';
import { extractTextFromImage } from '../utils/ocrServiceFrontend'; // OCR Frontend con Tesseract.js
import { detectMostLikelyAmount, formatChileanAmount } from '../utils/amountParser';
import { useConfirmDialog } from './ConfirmDialog';

/**
 * Componente para detección automática de montos en comprobantes
 */
const AmountDetection = ({ 
  file, 
  items = [],
  selectedItemId,
  onItemSelected,
  onAmountDetected, 
  onSkipFile,
  uploading,
  isVisible = true 
}) => {
  const { showAlert } = useConfirmDialog();
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [detectionResult, setDetectionResult] = useState(null);
  const [error, setError] = useState(null);
  const [showDetails, setShowDetails] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const hasAmount = Number(detectionResult?.amount) > 0;

  // Iniciar análisis automáticamente al montar el componente
  useEffect(() => {
    if (file && isVisible && !hasStarted && !isAnalyzing) {
      console.log('🚀 AmountDetection: Auto-starting analysis');
      startAnalysis();
    }
  }, [file, isVisible]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Inicia el análisis OCR del archivo
   */
  const startAnalysis = async () => {
    if (!file) return;

    setIsAnalyzing(true);
    setError(null);
    setHasStarted(true);

    let timeout;
    try {
      console.log('🎯 AmountDetection: Starting analysis for:', file.name || 'pasted image');
      
      // Timeout para evitar que se cuelgue indefinidamente
      const timeoutPromise = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Análisis OCR timeout (45s)')), 45000);
      });

      // Extraer texto usando OCR con timeout
      const ocrResult = await Promise.race([
        extractTextFromImage(file),
        timeoutPromise
      ]);
      
      if (!ocrResult.success) {
        throw new Error(ocrResult.error || 'Error en análisis OCR');
      }

      // Usar parser frontend para detectar montos
      const amountResult = detectMostLikelyAmount(ocrResult.text);
      
      setDetectionResult({
        amount: amountResult?.amount ?? null,
        confidence: amountResult?.confidence ?? 0,
        allMatches: amountResult?.allMatches ?? [],
        ocrText: ocrResult.text
      });

    } catch (err) {
      console.error('❌ AmountDetection: Error in analysis:', err);
      setError(err.message || 'Error al analizar la imagen');
    } finally {
      clearTimeout(timeout);
      setIsAnalyzing(false);
    }
  };

  /**
   * Confirma el monto detectado
   */
  const confirmAmount = () => {
    if (!selectedItemId) {
      showAlert({
        title: 'Selecciona un item',
        message: 'Por favor selecciona un item para vincular este comprobante',
        type: 'info'
      });
      return;
    }
    
    if (hasAmount) {
      onAmountDetected(detectionResult.amount, selectedItemId);
    }
  };

  /**
   * Rechaza el resultado y permite entrada manual
   */
  const rejectAmount = () => {
    onAmountDetected(null, selectedItemId, 'manual');
  };

  /**
   * Obtener clases CSS según nivel de confianza
   */
  const getConfidenceStyles = (confidence) => {
    const percent = (confidence || 0);
    
    if (percent >= 80) {
      return {
        bg: 'bg-green-50',
        border: 'border-green-200',
        text: 'text-green-600',
        titleText: 'text-green-800',
        amountText: 'text-green-700',
        icon: 'text-green-600'
      };
    } else if (percent >= 60) {
      return {
        bg: 'bg-yellow-50',
        border: 'border-yellow-200', 
        text: 'text-yellow-600',
        titleText: 'text-yellow-800',
        amountText: 'text-yellow-700',
        icon: 'text-yellow-600'
      };
    } else {
      return {
        bg: 'bg-red-50',
        border: 'border-red-200',
        text: 'text-red-600', 
        titleText: 'text-red-800',
        amountText: 'text-red-700',
        icon: 'text-red-600'
      };
    }
  };

  if (!isVisible) {
    return null;
  }

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 mt-4">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center space-x-2">
          <Search className="w-5 h-5 text-blue-600" />
          <h3 className="text-lg font-medium text-gray-900">
            Detección Automática de Monto
          </h3>
        </div>
      </div>

      {/* Estado analizando */}
      {isAnalyzing && (
        <div className="text-center py-6">
          <Loader2 className="w-8 h-8 text-blue-600 animate-spin mx-auto mb-3" />
          <p className="text-gray-600">Analizando comprobante...</p>
          <p className="text-sm text-gray-500 mt-1">
            Esto puede tomar unos segundos
          </p>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <div className="flex items-center space-x-2 mb-2">
            <XCircle className="w-5 h-5 text-red-600" />
            <h4 className="text-red-800 font-medium">Error en detección</h4>
          </div>
          <p className="text-red-700 text-sm mb-3">{error}</p>
          <div className="flex space-x-2">
            <button
              type="button"
              onClick={startAnalysis}
              disabled={uploading}
              className="px-3 py-1 bg-red-100 text-red-700 rounded text-sm hover:bg-red-200 transition-colors"
            >
              Reintentar
            </button>
          </div>
        </div>
      )}

      {/* Resultado exitoso */}
      {detectionResult && !error && (
        <div className="space-y-4">
          {hasAmount ? (
          <div className={`${getConfidenceStyles(detectionResult.confidence).bg} ${getConfidenceStyles(detectionResult.confidence).border} border rounded-lg p-4`}>
            <div className="flex items-center space-x-2 mb-3">
              <CheckCircle className={`w-5 h-5 ${getConfidenceStyles(detectionResult.confidence).icon}`} />
              <h4 className={`${getConfidenceStyles(detectionResult.confidence).titleText} font-medium`}>Monto detectado</h4>
            </div>
            
            <div className="text-center mb-4">
              <div className={`text-3xl font-bold ${getConfidenceStyles(detectionResult.confidence).amountText} mb-1`}>
                {formatChileanAmount(detectionResult.amount)}
              </div>
              <div className={`text-sm ${getConfidenceStyles(detectionResult.confidence).text}`}>
                Confianza: {Math.round((detectionResult.confidence || 0) * 100)}%
              </div>
            </div>

            {/* Selección de item */}
            <div className="bg-white border border-green-200 rounded p-3 mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                ¿A qué item corresponde este abono?
              </label>
              <select
                disabled={uploading}
                value={selectedItemId || ''}
                onChange={(e) => {
                  const newValue = e.target.value || null;
                  console.log('✓ Item seleccionado:', newValue);
                  onItemSelected(newValue);
                }}
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent"
              >
                <option value="">Selecciona un item...</option>
                {items.map((item, index) => {
                  // Asegurar que el item tenga ID (generar uno temporal si falta)
                  const itemId = item.id || `temp-${index}-${Date.now()}`;
                  const displayText = item.description || item.name || `Item ${index + 1}`;
                  return (
                    <option key={itemId} value={itemId}>
                      {displayText} - ${(item.price || 0).toLocaleString('es-CL')}
                      {item.paid_amount > 0 && ` (Abonado: $${item.paid_amount.toLocaleString('es-CL')})`}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Botones de acción */}
            <div className="flex space-x-3 justify-center">
              <button
                type="button"
                onClick={confirmAmount}
                disabled={uploading}
                className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors flex items-center space-x-2"
              >
                <CheckCircle className="w-4 h-4" />
                <span>Usar este monto</span>
              </button>
            </div>
          </div>
          ) : (
            <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div className="mb-1 flex items-center space-x-2">
                <XCircle className="h-5 w-5 text-amber-600" />
                <h4 className="font-medium text-amber-800">No se detectó un monto</h4>
              </div>
              <p className="text-sm text-amber-700">
                Adjunta el comprobante sin aplicar monto e ingresa el abono manualmente en el ítem.
              </p>
            </div>
          )}

          {/* Detalles técnicos (colapsible) */}
          <div className="border-t border-gray-200 pt-4">
            <button
              type="button"
              onClick={() => setShowDetails(!showDetails)}
              className="flex items-center space-x-2 text-sm text-gray-600 hover:text-gray-800 transition-colors"
            >
              {showDetails ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              <span>{showDetails ? 'Ocultar' : 'Ver'} detalles técnicos</span>
            </button>
            
            {showDetails && (
              <div className="mt-3 bg-gray-50 border border-gray-200 rounded p-3">
                <div className="text-xs text-gray-600 mb-2">
                  <strong>Texto OCR completo:</strong>
                </div>
                <div className="text-xs text-gray-800 bg-white border rounded p-2 max-h-32 overflow-y-auto font-mono">
                  {detectionResult.ocrText}
                </div>
                
                {detectionResult.allMatches && detectionResult.allMatches.length > 1 && (
                  <div className="mt-3">
                    <div className="text-xs text-gray-600 mb-2">
                      <strong>Otros montos detectados:</strong>
                    </div>
                    <div className="space-y-1">
                      {detectionResult.allMatches.slice(1, 4).map((match, index) => (
                        <div key={index} className="text-xs text-gray-700 bg-white border rounded p-2">
                          {formatChileanAmount(match.amount)} (Score: {match.score})
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" onClick={rejectAmount} disabled={uploading}
          className="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-700 hover:bg-gray-200 disabled:opacity-50">
          Adjuntar sin aplicar monto
        </button>
        <button type="button" onClick={onSkipFile} disabled={uploading}
          className="rounded-lg bg-red-100 px-3 py-2 text-sm text-red-700 hover:bg-red-200 disabled:opacity-50">
          Omitir archivo
        </button>
      </div>
    </div>
  );
};

export default AmountDetection;