FROM php:8.2-cli

# Install system dependencies and PHP extensions
RUN apt-get update && apt-get install -y \
    git curl zip unzip libpng-dev libonig-dev libxml2-dev libzip-dev \
    && docker-php-ext-install pdo_mysql mbstring exif pcntl bcmath gd zip \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# Install Composer
RUN curl -sS https://getcomposer.org/installer | php -- \
    --install-dir=/usr/local/bin --filename=composer

WORKDIR /app

# Install PHP dependencies
COPY composer.json composer.lock ./
RUN composer install

# Copy source code
COPY . .
RUN composer dump-autoload --optimize

ENV APP_ENV=local
ENV PORT=8000

EXPOSE 8000

# Start Laravel development server (NO nginx in dev)
CMD ["php", "artisan", "serve", "-host=0.0.0.0", "--port=8000"]