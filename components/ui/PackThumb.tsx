import React, { useState } from 'react';
import { Image, LayoutChangeEvent, Text, View } from 'react-native';
import { FONT } from '../../theme/ec';
import { useTheme } from './theme';

/**
 * A product picture. Uses the product photo when there is one; otherwise draws
 * a simple pack in the product's own package colour with its brand initials,
 * shaped loosely by category, so a shelf of products still looks like a shelf.
 */
export function PackThumb({
  imageUrl,
  color,
  brand,
  name,
  category,
  size,
  radius = 16,
}: {
  imageUrl?: string;
  color?: string;
  brand?: string;
  name?: string;
  category?: string;
  /** Fixed size in px; leave out to fill the parent's width (square). */
  size?: number;
  radius?: number;
}) {
  const { c } = useTheme();
  const [failed, setFailed] = useState(false);
  const [measured, setMeasured] = useState(0);
  const box = size ?? measured;
  const frame = size
    ? { width: size, height: size }
    : { width: '100%' as const, aspectRatio: 1 };
  const onLayout = size ? undefined : (e: LayoutChangeEvent) => setMeasured(e.nativeEvent.layout.width);

  if (imageUrl && !failed) {
    return (
      <View onLayout={onLayout} style={{ ...frame, borderRadius: radius, backgroundColor: c.thumbBg, padding: '7%', overflow: 'hidden' }}>
        <View style={{ flex: 1, borderRadius: Math.max(6, radius - 6), backgroundColor: '#FFFFFF', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
          <Image source={{ uri: imageUrl }} style={{ width: '88%', height: '88%' }} resizeMode="contain" onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
        </View>
      </View>
    );
  }
  const size_ = box || 100;

  const fill = validColor(color) || '#8A8F98';
  const cat = (category || '').toLowerCase();
  const shape =
    /dairy|milk|beverage|drink|juice|oil/.test(cat)
      ? { w: 0.36, h: 0.62, r: [0.14, 0.14, 0.06, 0.06] } // bottle / carton
      : /biscuit|snack|chocolate|personal|soap|care/.test(cat)
        ? { w: 0.66, h: 0.38, r: [0.08, 0.08, 0.08, 0.08] } // flat box
        : { w: 0.5, h: 0.6, r: [0.1, 0.1, 0.07, 0.07] }; // bag / pack
  const initials = (brand || name || '').replace(/[^A-Za-z0-9 ]/g, '').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <View onLayout={onLayout} style={{ ...frame, borderRadius: radius, backgroundColor: c.thumbBg, alignItems: 'center', justifyContent: 'flex-end' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View
        style={{
          width: size_ * shape.w,
          height: size_ * shape.h,
          marginBottom: size_ * 0.13,
          backgroundColor: fill,
          borderTopLeftRadius: size_ * shape.r[0],
          borderTopRightRadius: size_ * shape.r[1],
          borderBottomLeftRadius: size_ * shape.r[2],
          borderBottomRightRadius: size_ * shape.r[3],
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <View style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: '22%', backgroundColor: 'rgba(0,0,0,0.10)' }} />
        <View style={{ backgroundColor: 'rgba(255,255,255,0.9)', borderRadius: 4, paddingHorizontal: 3, paddingVertical: 1 }}>
          <Text style={{ fontFamily: FONT, fontSize: Math.max(8, size_ * 0.11), fontWeight: '800', color: '#16181D' }}>{initials || '•'}</Text>
        </View>
      </View>
    </View>
  );
}

function validColor(v?: string): string | null {
  return v && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : null;
}
