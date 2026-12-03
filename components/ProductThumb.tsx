import React, { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import {
  ThemeColors,
  FONTS,
  RADIUS,
  TYPOGRAPHY,
  getBrandMonogram,
  getProductImage,
} from '../theme/tokens';

interface ProductThumbProps {
  barcode: string;
  imageUrl?: string;
  brand?: string;
  name?: string;
  size: number;
  colors: ThemeColors;
  backgroundColor?: string;
}

export default function ProductThumb({
  barcode,
  imageUrl,
  brand,
  name,
  size,
  colors,
  backgroundColor,
}: ProductThumbProps) {
  const [failed, setFailed] = useState(false);
  const resolvedUri = getProductImage(barcode, imageUrl);
  const showImage = Boolean(resolvedUri) && !failed;
  const boxBg = backgroundColor || colors.surface;

  if (showImage) {
    return (
      <Image
        source={{ uri: resolvedUri }}
        style={[
          styles.image,
          { width: size, height: size, backgroundColor: boxBg },
        ]}
        resizeMode="cover"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <View
      style={[
        styles.fallback,
        {
          width: size,
          height: size,
          backgroundColor: colors.tagBg,
        },
      ]}
    >
      <Text
        style={[
          styles.monogram,
          {
            color: colors.tagText,
            fontSize: size >= 50 ? 16 : 12,
          },
        ]}
      >
        {getBrandMonogram(brand, name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  image: {
    borderRadius: RADIUS.card,
  },
  fallback: {
    borderRadius: RADIUS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monogram: {
    fontFamily: FONTS.sans,
    fontWeight: TYPOGRAPHY.weightSemibold,
  },
});
