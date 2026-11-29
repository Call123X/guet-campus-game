import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
w,h = im.size
cols = int(sys.argv[2]) if len(sys.argv)>2 else 100
rows = int(sys.argv[3]) if len(sys.argv)>3 else 38
def ch(px):
    r,g,b = px
    mx,mn = max(px),min(px)
    lum = (0.299*r+0.587*g+0.114*b)/255
    sat = 0 if mx==0 else (mx-mn)/mx
    if sat < 0.10:
        ramp = ' .:-=+*#%@'
        return ramp[min(9,int(lum*10))]
    if b >= r and b >= g:
        return '~' if lum>0.45 else ','
    if g >= r and g >= b:
        return 'T' if lum>0.28 else 't'
    return 'B' if lum>0.35 else 'b'
for y in range(0,h,max(1,h//rows)):
    print(''.join(ch(im.getpixel((x,y))) for x in range(0,w,max(1,w//cols))))
