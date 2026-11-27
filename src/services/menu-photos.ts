/**
 * Optimized WebP menu photos (card ~640px + mobile ~360px).
 * Original PNGs remain in menu-images/ for archival — not bundled.
 */
import margherita from "../../menu-images/optimized/pizza-s-margrita-pizza-9036f807.webp";
import margheritaSm from "../../menu-images/optimized/pizza-s-margrita-pizza-9036f807-sm.webp";
import angryMushroomPizza from "../../menu-images/optimized/pizza-s-angry-mushroom-b52798f5.webp";
import angryMushroomPizzaSm from "../../menu-images/optimized/pizza-s-angry-mushroom-b52798f5-sm.webp";
import pestoPizza from "../../menu-images/optimized/pizza-s-pesto-pizza-ed523466.webp";
import pestoPizzaSm from "../../menu-images/optimized/pizza-s-pesto-pizza-ed523466-sm.webp";
import devil from "../../menu-images/optimized/pizza-s-devil-003711e1.webp";
import devilSm from "../../menu-images/optimized/pizza-s-devil-003711e1-sm.webp";
import bianca from "../../menu-images/optimized/pizza-s-bianca-al-truffl-ac245a22.webp";
import biancaSm from "../../menu-images/optimized/pizza-s-bianca-al-truffl-ac245a22-sm.webp";
import farmhouse from "../../menu-images/optimized/pizza-s-farmhouse-54744233.webp";
import farmhouseSm from "../../menu-images/optimized/pizza-s-farmhouse-54744233-sm.webp";
import capreseFold from "../../menu-images/optimized/folds-caprse-sandwich-5e886d77.webp";
import capreseFoldSm from "../../menu-images/optimized/folds-caprse-sandwich-5e886d77-sm.webp";
import funghiFold from "../../menu-images/optimized/folds-krumsi-funngi-e238b735.webp";
import funghiFoldSm from "../../menu-images/optimized/folds-krumsi-funngi-e238b735-sm.webp";
import paneerFold from "../../menu-images/optimized/folds-panner-tikka-c4440558.webp";
import paneerFoldSm from "../../menu-images/optimized/folds-panner-tikka-c4440558-sm.webp";
import classicBread from "../../menu-images/optimized/garlicbread-classisc-gb-7ae14644.webp";
import classicBreadSm from "../../menu-images/optimized/garlicbread-classisc-gb-7ae14644-sm.webp";
import chefBread from "../../menu-images/optimized/garlicbread-grizzly-chwf-71921684.webp";
import chefBreadSm from "../../menu-images/optimized/garlicbread-grizzly-chwf-71921684-sm.webp";
import jalapenoBread from "../../menu-images/optimized/garlicbread-jalpeno-tomato-2c660d8a.webp";
import jalapenoBreadSm from "../../menu-images/optimized/garlicbread-jalpeno-tomato-2c660d8a-sm.webp";
import mushroomBread from "../../menu-images/optimized/garlicbread-angry-mushroom-ff00f17d.webp";
import mushroomBreadSm from "../../menu-images/optimized/garlicbread-angry-mushroom-ff00f17d-sm.webp";
import pestoBread from "../../menu-images/optimized/garlicbread-pesto-9da8c82f.webp";
import pestoBreadSm from "../../menu-images/optimized/garlicbread-pesto-9da8c82f-sm.webp";
import saltedFries from "../../menu-images/optimized/fries-salted-17145c08.webp";
import saltedFriesSm from "../../menu-images/optimized/fries-salted-17145c08-sm.webp";
import chipotleFries from "../../menu-images/optimized/fries-spicy-chipotla-5923ca24.webp";
import chipotleFriesSm from "../../menu-images/optimized/fries-spicy-chipotla-5923ca24-sm.webp";
import chilliCheeseFries from "../../menu-images/optimized/fries-chili-chese-1caacb2e.webp";
import chilliCheeseFriesSm from "../../menu-images/optimized/fries-chili-chese-1caacb2e-sm.webp";
import periPeriFries from "../../menu-images/optimized/fries-periperi-dfcd7c10.webp";
import periPeriFriesSm from "../../menu-images/optimized/fries-periperi-dfcd7c10-sm.webp";
import cheesePeriPeriFries from "../../menu-images/optimized/fries-chesse-peri-peri-4c52df4b.webp";
import cheesePeriPeriFriesSm from "../../menu-images/optimized/fries-chesse-peri-peri-4c52df4b-sm.webp";
import koreanFries from "../../menu-images/optimized/fries-korean-bbq-96dcb335.webp";
import koreanFriesSm from "../../menu-images/optimized/fries-korean-bbq-96dcb335-sm.webp";
import pestoDip from "../../menu-images/optimized/dips-pestodip-37f81411.webp";
import pestoDipSm from "../../menu-images/optimized/dips-pestodip-37f81411-sm.webp";
import honeyChilliDip from "../../menu-images/optimized/dips-honey-chilli-dip-52af6efc.webp";
import honeyChilliDipSm from "../../menu-images/optimized/dips-honey-chilli-dip-52af6efc-sm.webp";
import marinaraDip from "../../menu-images/optimized/dips-marinara-dip-e7e40808.webp";
import marinaraDipSm from "../../menu-images/optimized/dips-marinara-dip-e7e40808-sm.webp";
import ranchDip from "../../menu-images/optimized/dips-ranchi-dip-c97758ea.webp";
import ranchDipSm from "../../menu-images/optimized/dips-ranchi-dip-c97758ea-sm.webp";

const sets = {
  margherita: { card: margherita, mobile: margheritaSm },
  angryMushroomPizza: { card: angryMushroomPizza, mobile: angryMushroomPizzaSm },
  pestoPizza: { card: pestoPizza, mobile: pestoPizzaSm },
  devil: { card: devil, mobile: devilSm },
  bianca: { card: bianca, mobile: biancaSm },
  farmhouse: { card: farmhouse, mobile: farmhouseSm },
  capreseFold: { card: capreseFold, mobile: capreseFoldSm },
  funghiFold: { card: funghiFold, mobile: funghiFoldSm },
  paneerFold: { card: paneerFold, mobile: paneerFoldSm },
  classicBread: { card: classicBread, mobile: classicBreadSm },
  chefBread: { card: chefBread, mobile: chefBreadSm },
  jalapenoBread: { card: jalapenoBread, mobile: jalapenoBreadSm },
  mushroomBread: { card: mushroomBread, mobile: mushroomBreadSm },
  pestoBread: { card: pestoBread, mobile: pestoBreadSm },
  saltedFries: { card: saltedFries, mobile: saltedFriesSm },
  chipotleFries: { card: chipotleFries, mobile: chipotleFriesSm },
  chilliCheeseFries: { card: chilliCheeseFries, mobile: chilliCheeseFriesSm },
  periPeriFries: { card: periPeriFries, mobile: periPeriFriesSm },
  cheesePeriPeriFries: { card: cheesePeriPeriFries, mobile: cheesePeriPeriFriesSm },
  koreanFries: { card: koreanFries, mobile: koreanFriesSm },
  pestoDip: { card: pestoDip, mobile: pestoDipSm },
  honeyChilliDip: { card: honeyChilliDip, mobile: honeyChilliDipSm },
  marinaraDip: { card: marinaraDip, mobile: marinaraDipSm },
  ranchDip: { card: ranchDip, mobile: ranchDipSm },
} as const;

export const menuPhotos = {
  margherita: sets.margherita.card,
  angryMushroomPizza: sets.angryMushroomPizza.card,
  pestoPizza: sets.pestoPizza.card,
  devil: sets.devil.card,
  bianca: sets.bianca.card,
  farmhouse: sets.farmhouse.card,
  capreseFold: sets.capreseFold.card,
  funghiFold: sets.funghiFold.card,
  paneerFold: sets.paneerFold.card,
  classicBread: sets.classicBread.card,
  chefBread: sets.chefBread.card,
  jalapenoBread: sets.jalapenoBread.card,
  mushroomBread: sets.mushroomBread.card,
  pestoBread: sets.pestoBread.card,
  saltedFries: sets.saltedFries.card,
  chipotleFries: sets.chipotleFries.card,
  chilliCheeseFries: sets.chilliCheeseFries.card,
  periPeriFries: sets.periPeriFries.card,
  cheesePeriPeriFries: sets.cheesePeriPeriFries.card,
  koreanFries: sets.koreanFries.card,
  pestoDip: sets.pestoDip.card,
  honeyChilliDip: sets.honeyChilliDip.card,
  marinaraDip: sets.marinaraDip.card,
  ranchDip: sets.ranchDip.card,
};

const mobileByCard = new Map<string, string>();
for (const set of Object.values(sets)) {
  mobileByCard.set(set.card, set.mobile);
}

/** Responsive srcset for a seeded menu card URL. */
export function menuImageSrcSet(cardUrl: string | undefined): string | undefined {
  if (!cardUrl) return undefined;
  const mobile = mobileByCard.get(cardUrl);
  if (!mobile) return undefined;
  return `${mobile} 360w, ${cardUrl} 640w`;
}
