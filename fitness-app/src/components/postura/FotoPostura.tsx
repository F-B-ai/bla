import React, { useEffect, useState } from 'react';
import { View, Image, Text, ActivityIndicator, StyleSheet, StyleProp, ImageStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, fontSize } from '../../config/theme';
import { fotoPosturaDalServer, spiegaErroreFoto } from '../../services/posturalService';
import { VistaPostura } from '../../domain/accessoPostura';

// ============================================================
// UNA FOTO POSTURALE — chiesta al server, non presa da un link
// ------------------------------------------------------------
// 13 dicembre 2026. La foto la consegna il server, solo a chi segue
// l'allievo (functions/src/postura.ts, fotoPostura). Mentre arriva
// si vede un cerchio che gira; se non c'è, un segnaposto; se non si
// può vedere, il motivo in due parole.
// ============================================================

interface Props {
  assessmentId: string;
  vista: VistaPostura;
  style?: StyleProp<ImageStyle>;
}

type Stato =
  | { tipo: 'carico' }
  | { tipo: 'foto'; uri: string }
  | { tipo: 'vuota' }
  | { tipo: 'errore'; testo: string };

export const FotoPostura: React.FC<Props> = ({ assessmentId, vista, style }) => {
  const [stato, setStato] = useState<Stato>({ tipo: 'carico' });

  useEffect(() => {
    let vivo = true;
    setStato({ tipo: 'carico' });
    fotoPosturaDalServer(assessmentId, vista)
      .then((uri) => { if (vivo) setStato(uri ? { tipo: 'foto', uri } : { tipo: 'vuota' }); })
      .catch((err) => { if (vivo) setStato({ tipo: 'errore', testo: spiegaErroreFoto(err) }); });
    return () => { vivo = false; };
  }, [assessmentId, vista]);

  if (stato.tipo === 'foto') {
    return <Image source={{ uri: stato.uri }} style={style} accessibilityLabel="Foto posturale" />;
  }
  return (
    <View style={[style as object, styles.vuoto]}>
      {stato.tipo === 'carico' ? (
        <ActivityIndicator size="small" color={colors.textSecondary} />
      ) : stato.tipo === 'vuota' ? (
        <Ionicons name="image-outline" size={22} color={colors.textLight} />
      ) : (
        <>
          <Ionicons name="lock-closed-outline" size={18} color={colors.textLight} />
          <Text style={styles.testo} numberOfLines={3}>{stato.testo}</Text>
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  vuoto: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    padding: 4,
  },
  testo: { fontSize: fontSize.xs, color: colors.textLight, textAlign: 'center', marginTop: 2 },
});
