import Image from 'next/image';
import Link from 'next/link';
import { business } from '@/lib/config';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardContent } from '@/components/ui/card';

export default function AdminNotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center p-4 sm:p-8 bg-[linear-gradient(135deg,#FFF7F0_0%,#FFF3E8_50%,#FFE8D6_100%)] text-[#1A1A1A]">
      <Card className="w-full max-w-md relative z-10 bg-white/70 backdrop-blur-xl border-white/40 shadow-2xl overflow-hidden p-4 sm:p-6 rounded-3xl text-center">
        <CardHeader className="space-y-4 pb-4">
          <div className="flex justify-center">
            <Image
              src={business.logoUrl || '/logo.png'}
              alt={business.name}
              width={160}
              height={100}
              className="h-14 w-auto object-contain"
              priority
            />
          </div>
          <div>
            <p className="text-6xl font-black text-orange-500/80 select-none" aria-hidden="true">
              404
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900 mt-2">
              Page Not Found
            </h1>
            <p className="text-sm text-gray-500 mt-2">
              The requested admin page does not exist or could not be found.
            </p>
          </div>
        </CardHeader>
        <CardContent className="pt-2">
          <Button asChild className="w-full h-11 text-sm font-semibold">
            <Link href="/">Return to Admin</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
